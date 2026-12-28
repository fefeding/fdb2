
import * as requestHelper from '@/utils/request';
import type { AxiosRequestConfig } from 'axios';
import * as eventBus from '../base/eventBus';
import config from '../base/config';
import { isElectron } from '@/base/detect';
import { vscodeApiRequest } from '@/platform/vscode/rpc';
import i18n from '@/i18n';



export function getRequestUrl(api: string) {
    if(/^(http(s)?:)?\/\//.test(api)) return api;
    const apiUrl = config.apiUrl || `${location.protocol}//${location.hostname}${[80,443].includes(Number(location.port))?'':(':'+location.port)}`;
    return `${apiUrl.trim()}${config.prefix}${api}`;
}

export async function requestServer(url: string, data?: any, option?: AxiosRequestConfig) {
    // VSCode webview 环境：通过 webview 消息桥调用扩展宿主（宿主内直连 server 路由）
    if (typeof __VS_CODE_ENV__ !== 'undefined' && __VS_CODE_ENV__) {
        try {
            const apiPath = url.replace(/^(http(s)?:)?\/\//, '').replace(/.*?\/api\//, '/api/');
            // 备份/恢复、大表导出、维护操作可能远超 60s，放宽这类请求的 RPC 超时并转发进度回调
            const isLongRunning = /\/api\/database\/(exportTableDataTo|backup|restore|optimize|analyze|repair|exportSchema|importSchema|exportStructure|importStructure)/i.test(apiPath);
            const body = await vscodeApiRequest(
                apiPath,
                data,
                isLongRunning ? 30 * 60 * 1000 : undefined,
                (option as any)?.onProgress
            );
            return {
                status: 200,
                statusText: 'OK',
                data: body
            };
        } catch (error: any) {
            console.error('VSCode 消息桥调用失败:', error);
            return {
                status: 500,
                statusText: 'Internal Server Error',
                data: {
                    ret: 500,
                    msg: error?.message || '执行失败'
                }
            };
        }
    }
    // 检查是否在 Electron 环境中运行
    const electronAPI = (window as any).electronAPI;
    if (isElectron && electronAPI?.api && electronAPI?.isPackaged) {
        // 在 Electron 生产环境中，通过 IPC 通信调用后端 API
        try {
            const apiPath = url.replace(/^(http(s)?:)?\/\//, '').replace(/.*?\/api\//, '/api/');
            // Vue 响应式对象（Proxy）无法被 Electron IPC 的 structured clone 序列化
            // 通过 JSON 序列化/反序列化转为纯对象
            const plainData = data != null ? JSON.parse(JSON.stringify(data)) : {};
            plainData.__locale = String(i18n.global.locale.value || 'en-US');
            const res = await electronAPI.api.request(apiPath, plainData);

            // 模拟 HTTP 响应格式
            return {
                status: 200,
                statusText: 'OK',
                data: res
            };
        } catch (error: any) {
            console.error('Electron IPC 调用失败:', error);
            return {
                status: 500,
                statusText: 'Internal Server Error',
                data: {
                    ret: 500,
                    msg: error?.message || '执行失败'
                }
            };
        }
    } else {
        // 在浏览器环境或 Electron 开发模式中使用 HTTP 请求
        url = getRequestUrl(url);
        const res = await requestHelper.request(url, data, {
            ...(option || {}),
            headers: {
                ...(option?.headers || {}),
                'x-app-locale': String(i18n.global.locale.value || 'en-US')
            }
        });
        return res;
    }
}

// 请求服务
export async function request<T = any>(url: string, data?: any, option?: AxiosRequestConfig) {    
    const res = await requestServer(url, data, option);
    
    // 处理服务器直接返回的数据（如数组）
    if (!res || res instanceof Array) {
        return res as T;
    }
    
    // 确保res是对象类型
    if (typeof res !== 'object') {
        return res as T;
    }
    
    // 检查HTTP状态码
    if(res.status !== 200) {
        throw {
            ret: res.status,
            msg: res.data?.msg || res.statusText,
            message: res.data?.msg || res.statusText,
        };
    }
    
    // 处理新的响应格式 {ret:0,msg:'',data:any}
    const responseData = res.data;
    
        
    // 特殊处理登录态失效的情况
    if(responseData.ret === 50001) {
        console.error('登陆态失效，请重新登陆后再试');
        eventBus.publish(eventBus.AUTHTIMEOUT, { message: responseData.msg || '登陆态失效，请重新登陆后再试' });
    }
    
    // 返回data字段内容
    return responseData as T;
}

// 请求管理端接口代理
export async function requestBaseServerApi(api: string, data?: any): Promise<any> {
    return request('/admin/requestBaseServer', {
        api,
        data,
    });
}