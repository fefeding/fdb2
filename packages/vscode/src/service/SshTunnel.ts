/**
 * SSH 隧道连接（零新 npm 依赖，复用系统 ssh 的 -L 本地端口转发）。
 *
 * 支持 ~/.ssh/config 主机别名与私钥认证（BatchMode=yes，不交互输密码）。
 * 隧道启动后提供「以隧道端口新建连接」快捷动作，继承原连接类型与凭据；
 * 扩展停用时自动终止全部 ssh 子进程，避免孤儿进程。
 */
import * as vscode from 'vscode';
import * as net from 'net';
import * as os from 'os';
import { spawn, type ChildProcess } from 'child_process';
import type { DatabaseBridge } from './DatabaseBridge';

export interface SshTunnelSpec {
  sshHost: string;
  sshUser?: string;
  sshPort?: number;
  identityFile?: string;
  targetHost: string;
  targetPort: number;
  localPort: number;
}

export interface ActiveTunnel {
  key: string;
  spec: SshTunnelSpec;
  child: ChildProcess;
  startedAt: number;
  /** 由此隧道自动创建的连接 id；隧道停止时统一禁用，避免指向失效端口 */
  createdConnectionIds: string[];
}

export function buildSshArgs(spec: SshTunnelSpec): string[] {
  const args = ['-N', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30'];
  if (spec.sshPort && spec.sshPort !== 22) args.push('-p', String(spec.sshPort));
  if (spec.identityFile) args.push('-i', spec.identityFile);
  args.push('-L', `${spec.localPort}:${spec.targetHost}:${spec.targetPort}`);
  const destination = spec.sshUser ? `${spec.sshUser}@${spec.sshHost}` : spec.sshHost;
  args.push(destination);
  return args;
}

export function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export class SshTunnelManager implements vscode.Disposable {
  private readonly tunnels = new Map<string, ActiveTunnel>();
  private readonly status: vscode.StatusBarItem;
  private seq = 0;

  constructor(private readonly bridge: DatabaseBridge) {
    this.status = vscode.window.createStatusBarItem('dbtool.sshTunnel', vscode.StatusBarAlignment.Left, 51);
    this.status.command = 'dbtool.manageSshTunnels';
    this.refreshStatus();
  }

  get active(): ActiveTunnel[] {
    return [...this.tunnels.values()];
  }

  /** 交互式创建 SSH 隧道，并可选自动生成指向隧道端口的连接。 */
  async startInteractive(): Promise<void> {
    const sshHost = await vscode.window.showInputBox({
      prompt: 'SSH 主机（支持 ~/.ssh/config 中配置的别名，如 bastion）',
      placeHolder: 'bastion 或 1.2.3.4',
      ignoreFocusOut: true,
    });
    if (!sshHost) return;
    const sshUser = await vscode.window.showInputBox({
      prompt: 'SSH 用户名（可留空，使用 ~/.ssh/config 或本机用户）',
      placeHolder: 'deploy',
      ignoreFocusOut: true,
    });
    if (sshUser === undefined) return;
    const target = await vscode.window.showInputBox({
      prompt: '目标数据库地址与端口（从 SSH 服务器视角）',
      value: '127.0.0.1:3306',
      ignoreFocusOut: true,
    });
    if (!target) return;
    const match = target.match(/^([^:]+):(\d+)$/);
    if (!match) {
      vscode.window.showErrorMessage('目标格式应为 host:port，例如 127.0.0.1:3306。');
      return;
    }
    const identityFile = await vscode.window.showInputBox({
      prompt: 'SSH 私钥路径（可留空，使用默认密钥）',
      placeHolder: '~/.ssh/id_ed25519',
      ignoreFocusOut: true,
    });
    if (identityFile === undefined) return;

    let localPort: number;
    try {
      localPort = await pickFreePort();
    } catch (e: any) {
      vscode.window.showErrorMessage(`无法分配本地端口：${e?.message || e}`);
      return;
    }
    const spec: SshTunnelSpec = {
      sshHost: sshHost.trim(),
      sshUser: sshUser.trim() || undefined,
      identityFile: identityFile.trim() ? expandHome(identityFile.trim()) : undefined,
      targetHost: match[1].trim(),
      targetPort: Number(match[2]),
      localPort,
    };
    try {
      const tunnel = await this.start(spec);
      const pick = await vscode.window.showInformationMessage(
        `SSH 隧道已建立：127.0.0.1:${tunnel.spec.localPort} → ${spec.targetHost}:${spec.targetPort}（经 ${spec.sshHost}）`,
        '用此端口新建连接'
      );
      if (pick === '用此端口新建连接') await this.createConnectionForTunnel(tunnel);
    } catch (e: any) {
      vscode.window.showErrorMessage(`SSH 隧道启动失败：${e?.message || String(e)}。请确认密钥认证、~/.ssh/config 与 ssh 命令可用。`);
    }
  }

  async start(spec: SshTunnelSpec): Promise<ActiveTunnel> {
    const args = buildSshArgs(spec);
    const child = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
    const key = `tunnel_${++this.seq}`;
    const tunnel: ActiveTunnel = { key, spec, child, startedAt: Date.now(), createdConnectionIds: [] };
    this.tunnels.set(key, tunnel);
    this.refreshStatus();

    child.on('exit', (code) => {
      this.tunnels.delete(key);
      this.refreshStatus();
      void this.disableCreatedConnections(tunnel);
      if (code && code !== 0) {
        this.log(`SSH 隧道 ${key} 退出（code=${code}）：${stderr.trim()}`);
      }
    });
    child.on('error', (err) => {
      this.tunnels.delete(key);
      this.refreshStatus();
      void this.disableCreatedConnections(tunnel);
      this.log(`SSH 隧道 ${key} 无法启动 ssh 命令：${err.message}`);
    });

    // 等待本地端口开始监听；即使 ssh 仍在认证，端口就绪即可供数据库驱动连接
    const ok = await waitForPort(spec.localPort, 4000);
    if (!ok) {
      this.stop(key);
      throw new Error(stderr.trim() || '本地转发端口未就绪（ssh 连接失败或认证超时）');
    }
    return tunnel;
  }

  async manage(): Promise<void> {
    const items = [
      ...this.active.map((t) => ({
        label: `$(remote) 127.0.0.1:${t.spec.localPort}`,
        description: `→ ${t.spec.targetHost}:${t.spec.targetPort}（经 ${t.spec.sshHost}）`,
        tunnel: t,
      })),
      { label: '$(add) 新建 SSH 隧道…', tunnel: undefined },
    ];
    const pick = await vscode.window.showQuickPick(items, { placeHolder: '管理 SSH 隧道' });
    if (!pick) return;
    if (!pick.tunnel) {
      await this.startInteractive();
      return;
    }
    const action = await vscode.window.showQuickPick(
      ['用此端口新建连接', '复制本地地址', '停止隧道'],
      { placeHolder: `127.0.0.1:${pick.tunnel.spec.localPort}` }
    );
    if (action === '用此端口新建连接') await this.createConnectionForTunnel(pick.tunnel);
    else if (action === '复制本地地址') await vscode.env.clipboard.writeText(`127.0.0.1:${pick.tunnel.spec.localPort}`);
    else if (action === '停止隧道') this.stop(pick.tunnel.key);
  }

  private async createConnectionForTunnel(tunnel: ActiveTunnel): Promise<void> {
    const conns = (await this.bridge.call<any[]>('/api/database/getConnections')) || [];
    const bases = conns.filter((c) => c.type !== 'remote' && c.type !== 'mongodb');
    const pick = await vscode.window.showQuickPick(
      bases.map((c) => ({ label: c.name, description: `${(c.type || '').toUpperCase()} ${c.host || ''}:${c.port || ''}`, conn: c })),
      { placeHolder: '选择要继承类型与凭据的原连接（仅替换 host/port）' }
    );
    if (!pick) return;
    const source = pick.conn;
    const name = `${source.name} (SSH ${tunnel.spec.localPort})`;
    try {
      // 不复制原连接密码，避免凭据扩散到额外保存的配置；隧道停止时自动禁用该连接
      const { password: _password, ...rest } = source;
      const created = await this.bridge.call<any>('/api/database/addConnection', {
        ...rest,
        id: undefined,
        createdAt: undefined,
        updatedAt: undefined,
        name,
        host: '127.0.0.1',
        port: tunnel.spec.localPort,
        enabled: true,
      });
      if (created?.id) tunnel.createdConnectionIds.push(String(created.id));
      vscode.window.showInformationMessage(
        `已创建连接「${name}」，指向隧道 127.0.0.1:${tunnel.spec.localPort}（未复制密码；隧道停止后会自动禁用该连接）。`
      );
    } catch (e: any) {
      vscode.window.showErrorMessage(`创建隧道连接失败：${e?.message || String(e)}`);
    }
  }

  private async disableCreatedConnections(tunnel: ActiveTunnel): Promise<void> {
    for (const id of tunnel.createdConnectionIds) {
      try {
        await this.bridge.call('/api/database/updateConnection', { id, enabled: false });
      } catch (e: any) {
        this.log(`禁用隧道连接 ${id} 失败：${e?.message || String(e)}`);
      }
    }
    tunnel.createdConnectionIds.length = 0;
  }

  stop(key: string): void {
    const t = this.tunnels.get(key);
    if (!t) return;
    t.child.kill('SIGTERM');
    this.tunnels.delete(key);
    this.refreshStatus();
    void this.disableCreatedConnections(t);
  }

  stopAll(): void {
    for (const key of [...this.tunnels.keys()]) this.stop(key);
  }

  dispose(): void {
    this.stopAll();
    this.status.dispose();
  }

  private refreshStatus(): void {
    const n = this.tunnels.size;
    if (n === 0) {
      this.status.hide();
    } else {
      this.status.text = `$(remote) fdb2 SSH 隧道 ×${n}`;
      this.status.tooltip = '点击管理 / 停止 SSH 隧道';
      this.status.show();
    }
  }

  private log(line: string): void {
    console.error(`[fdb2-ssh] ${line}`);
  }
}

function expandHome(p: string): string {
  return p.startsWith('~/') ? os.homedir() + p.slice(1) : p;
}

function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const attempt = () => {
      const socket = net.connect({ host: '127.0.0.1', port });
      const done = (ok: boolean) => {
        socket.destroy();
        if (ok || Date.now() >= deadline) resolve(ok);
        else setTimeout(attempt, 150);
      };
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
    };
    attempt();
  });
}
