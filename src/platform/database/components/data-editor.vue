<template>
  <div class="modal fade" :class="{ show: visible }" :style="{ display: visible ? 'block' : 'none' }">
    <div class="modal-dialog modal-lg">
      <div class="modal-content">
        <div class="modal-header" style="padding: 15px;">
          <h5 class="modal-title">
            <i class="bi bi-pencil-square" v-if="isEdit"></i>
            <i class="bi bi-plus-circle" v-else></i>
            {{ isEdit ? $t('dataEditor.editData') : $t('dataEditor.addData') }}
          </h5>
          <button type="button" class="btn-close" @click="closeModal"></button>
        </div>
        
        <div class="modal-body">
          <form @submit.prevent="handleSubmit">
            <!-- 文档型（MongoDB）：整个文档以 JSON 编辑（CodeMirror 高亮 + 格式化），无列定义 -->
            <div v-if="isDocDb" class="mb-3">
              <div class="d-flex align-items-center mb-1">
                <label class="form-label mb-0">
                  {{ nounLabel }} JSON
                  <small class="text-muted ms-2">{{ isEdit ? $t('dataEditor.editDocHint') : $t('dataEditor.newDocHint') }}</small>
                </label>
                <button type="button" class="btn btn-outline-secondary btn-sm ms-auto" @click="formatDocJson">
                  <i class="bi bi-magic"></i> {{ $t('common.format') }}
                </button>
              </div>
              <div ref="docEditorRef" class="doc-json-editor"></div>
              <div v-if="docJsonError" class="text-danger small mt-1">{{ docJsonError }}</div>
              <div v-else class="text-muted small mt-1">
                {{ isEdit ? $t('dataEditor.docSaveEditHint') : $t('dataEditor.docSaveInsertHint') }}
              </div>
            </div>
            <div v-if="!isDocDb" class="row g-3">
              <div 
                v-for="column in columns" 
                :key="column.name" 
                :data-type="column.type"
                class="col-md-6"
              >
                <label class="form-label">
                  {{ column.name }}
                  <span v-if="column.isPrimary" class="text-danger">*</span>
                  <small class="text-muted ms-2">{{ column.type }}</small>
                </label>
                
                <!-- 主键且自增时禁用编辑或隐藏 -->
                <input 
                  v-if="column.isPrimary && column.isAutoIncrement"
                  type="text" 
                  data-type="primary"
                  class="form-control" 
                  :value="isEdit ? formData[column.name] : $t('dataEditor.autoGenerate')"
                  disabled
                  readonly
                >
                <!-- 数字输入框 -->
                <input 
                  v-else-if="isNumberInput(column.type)"
                  type="number" 
                  data-type="number"
                  class="form-control" 
                  v-model="formData[column.name]"
                  :placeholder="$t('dataEditor.inputPlaceholder', { name: column.name })"
                  :required="!column.nullable"
                  :step="isDecimalInput(column.type) ? '0.01' : '1'"
                >
                <!-- 日期时间选择器 -->
                <input 
                  v-else-if="isDateInput(column.type)"
                  type="datetime-local" 
                  class="form-control" 
                  data-type="date"
                  v-model="formData[column.name]"
                  :required="!column.nullable"
                >
                <!-- 文本域 -->
                <textarea 
                  v-else-if="isTextArea(column.type)"
                  class="form-control" 
                  data-type="textarea"
                  v-model="formData[column.name]"
                  :placeholder="$t('dataEditor.inputPlaceholder', { name: column.name })"
                  :required="!column.nullable"
                  rows="3"
                ></textarea>
                <!-- 下拉选择（枚举） -->
                <select 
                  v-else-if="isEnumInput(column.type)"
                  class="form-select" 
                  data-type="select"
                  v-model="formData[column.name]"
                  :required="!column.nullable"
                >
                  <option value="">{{ $t('dataEditor.selectPlaceholder') }}</option>
                  <option v-for="option in getEnumOptions(column.type)" :key="option" :value="option">
                    {{ option }}
                  </option>
                </select>
                <!-- 布尔值 -->
                <select 
                  v-else-if="isBooleanInput(column.type)"
                  class="form-select" 
                  data-type="boolean"
                  v-model="formData[column.name]"
                >
                  <option :value="true">{{ $t('dataEditor.trueLabel') }}</option>
                  <option :value="false">{{ $t('dataEditor.falseLabel') }}</option>
                </select>
                <!-- JSON类型 -->
                <div v-else-if="isJsonInput(column.type, 'input') || isArrayInput(column.type)" class="json-editor">
                  <div class="json-editor-container" :ref="(el) => setJsonEditorRef(el, column.name)" style="border: 1px solid var(--db-border-lighter); border-radius: 0.375rem; overflow: hidden; height: 200px;">
                  </div>
                  <div class="d-flex justify-content-between mt-1">
                    <small :class="jsonError[column.name] ? 'text-danger' : 'text-success'">
                      {{ jsonError[column.name] || $t('dataEditor.jsonCorrect') }}
                    </small>
                    <button 
                      type="button" 
                      class="btn btn-sm btn-outline-primary" 
                      @click="formatJson(column.name)"
                    >
                      {{ $t('common.format') }}
                    </button>
                  </div>
                </div>
                <!-- 默认输入框 -->
                <input 
                  v-else
                  type="text" 
                  data-type="normal"
                  class="form-control" 
                  v-model="formData[column.name]"
                  :placeholder="$t('dataEditor.inputPlaceholder', { name: column.name })"
                  :required="!column.nullable"
                >
              </div>
            </div>
          </form>
        </div>
        
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" @click="closeModal">
            {{ $t('common.cancel') }}
          </button>
          <button type="button" class="btn btn-primary" @click="handleSubmit" :disabled="loading">
            <span v-if="loading" class="spinner-border spinner-border-sm me-2"></span>
            {{ isEdit ? $t('dataEditor.updateBtn') : $t('dataEditor.insertBtn') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ref, watch, computed, nextTick, onBeforeUnmount } from 'vue';
import { useI18n } from 'vue-i18n';
import { DatabaseService } from '@/service/database';
import { modal } from '@/utils/modal';
import { toast } from '@/utils/toast';
import { isNumericType, isBooleanType, isDateTimeType, isTextType, isJsonType, isArrayType } from '@/utils/database-types';
import { isDocumentDb, nounOf } from '@/typings/database-types';

// CodeMirror imports
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLineGutter, highlightActiveLine, drawSelection, placeholder } from '@codemirror/view';
import { defaultKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';

const databaseService = new DatabaseService();
const { t } = useI18n();

const props = defineProps<{
  visible: boolean;
  isEdit: boolean;
  data?: any;
  columns: any[];
  connection?: any;
  database?: string;
  tableName?: string;
}>();

const emit = defineEmits<{
  'close': [];
  'submit': [data: any];
}>();

// 表单数据
const formData = ref<any>({});
const loading = ref(false);

// 文档型（MongoDB）：整份文档以 JSON 编辑（CodeMirror，与列级 JSON 字段同一套高亮）
const isDocDb = computed(() => isDocumentDb((props.connection as any)?.type));
const nounLabel = computed(() => nounOf((props.connection as any)?.type, 'record'));
const docJson = ref<string>('{\n  \n}');
const docJsonError = ref<string>('');
const docEditorRef = ref<HTMLElement | null>(null);
const docEditorInstance = ref<EditorView | null>(null);

// 打开/切换文档时初始化 JSON 文本，并（重新）挂载编辑器
watch(
  () => [props.visible, props.data, props.isEdit],
  async () => {
    if (!props.visible || !isDocDb.value) return;
    docJsonError.value = '';
    docJson.value = props.isEdit && props.data
      ? JSON.stringify(props.data, null, 2)
      : '{\n  \n}';
    await nextTick();
    initDocEditor();
  },
  { immediate: true, deep: true }
);

/** 创建/重建文档 JSON 编辑器（docJson 为唯一数据源） */
function initDocEditor() {
  if (!docEditorRef.value || !isDocDb.value) return;
  if (docEditorInstance.value) {
    docEditorInstance.value.destroy();
    docEditorInstance.value = null;
  }
  const state = EditorState.create({
    doc: docJson.value,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      drawSelection(),
      placeholder('{\n  \n}'),
      json(),
      syntaxHighlighting(defaultHighlightStyle),
      keymap.of(defaultKeymap),
      EditorView.lineWrapping,
      EditorView.updateListener.of(update => {
        if (update.docChanged) docJson.value = update.state.doc.toString();
      }),
      EditorView.theme({
        '&': { fontSize: '13px', border: '1px solid var(--db-border-soft, #dee2e6)', borderRadius: '4px' },
        '.cm-content': { minHeight: '220px', fontFamily: 'var(--bs-font-monospace, monospace)' },
        '.cm-focused': { outline: 'none' },
        '.cm-activeLineGutter': { backgroundColor: 'var(--db-border-soft)' },
        '.cm-activeLine': { backgroundColor: 'var(--db-border-soft)' }
      })
    ]
  });
  docEditorInstance.value = new EditorView({ state, parent: docEditorRef.value });
}

function destroyDocEditor() {
  docEditorInstance.value?.destroy();
  docEditorInstance.value = null;
}

/** 格式化：解析当前内容并重新缩进，解析失败时给出提示 */
function formatDocJson() {
  try {
    const parsed = JSON.parse(docJson.value);
    const formatted = JSON.stringify(parsed, null, 2);
    docJson.value = formatted;
    docJsonError.value = '';
    docEditorInstance.value?.dispatch({
      changes: { from: 0, to: docEditorInstance.value.state.doc.length, insert: formatted }
    });
  } catch (e: any) {
    docJsonError.value = t('dataEditor.docJsonInvalid', { message: e?.message || e });
  }
}

// JSON 文本数据
const jsonText = ref<any>({});
// JSON 验证错误
const jsonError = ref<any>({});

// CodeMirror 实例和 DOM 引用
const jsonEditorRefs = ref<Record<string, HTMLElement | null>>({});
const jsonEditorInstances = ref<Record<string, EditorView>>({});

// 动态设置 ref
function setJsonEditorRef(el: any, columnName: string) {
  if (el) {
    jsonEditorRefs.value[columnName] = el as HTMLElement;
  }
}

// 监听显示状态变化
watch(() => props.visible, async (visible) => {
  if (visible) {
    initializeFormData();
    await nextTick();
    initJsonEditors();
  } else {
    destroyJsonEditors();
    destroyDocEditor();
  }
});

// 初始化 JSON 编辑器
function initJsonEditors() {
  props.columns.forEach(column => {
    if (isJsonInput(column.type, 'input') || isArrayInput(column.type)) {
      const container = jsonEditorRefs.value[column.name];
      if (!container || jsonEditorInstances.value[column.name]) return;

      const state = EditorState.create({
        doc: jsonText.value[column.name] || '',
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          drawSelection(),
          placeholder(t('dataEditor.jsonPlaceholder', { name: column.name })),
          json(),
          syntaxHighlighting(defaultHighlightStyle),
          keymap.of(defaultKeymap),
          EditorView.lineWrapping,
          EditorView.updateListener.of(update => {
            if (update.docChanged) {
              const newValue = update.state.doc.toString();
              jsonText.value[column.name] = newValue;
              validateJson(column.name);
            }
          }),
          EditorView.theme({
            '&': {
              height: '100%',
              fontSize: '14px',
              fontFamily: 'Monaco, Menlo, Consolas, "Courier New", monospace',
              backgroundColor: 'var(--db-bg-soft2)'
            },
            '.cm-content': {
              padding: '10px',
              minHeight: '100%',
              backgroundColor: 'var(--db-surface)'
            },
            '.cm-gutters': {
              backgroundColor: 'var(--db-bg-soft2)',
              color: 'var(--db-text-muted)',
              borderRight: '1px solid var(--db-border-lighter)'
            },
            '.cm-activeLineGutter': {
              backgroundColor: 'var(--db-border-soft)'
            },
            '.cm-activeLine': {
              backgroundColor: 'var(--db-border-soft)'
            }
          })
        ]
      });

      const view = new EditorView({
        state,
        parent: container
      });

      jsonEditorInstances.value[column.name] = view;
    }
  });
}

// 销毁 JSON 编辑器
function destroyJsonEditors() {
  Object.values(jsonEditorInstances.value).forEach(view => {
    view.destroy();
  });
  jsonEditorInstances.value = {};
}

// 初始化表单数据
function initializeFormData() {
  formData.value = {};
  jsonText.value = {};
  jsonError.value = {};
  
  props.columns.forEach(column => {
    if (props.isEdit && props.data) {
      // 编辑模式：使用现有数据
      if(isDateInput(column.type)) {
        formData.value[column.name] = props.data[column.name] ? new Date(props.data[column.name]).toISOString().slice(0, 16) : null;
      }
      else if (isJsonInput(column.type) || isArrayInput(column.type)) {
        let value = props.data[column.name];
        if (typeof value === 'string') {
          try {
            value = JSON.parse(value);
          } catch (e) {
            value = props.data[column.name];
          }
        }
        formData.value[column.name] = value;
        jsonText.value[column.name] = JSON.stringify(value, null, 2);
      }
      else formData.value[column.name] = props.data[column.name];
    } else {
      // 新增模式：设置默认值
      if (column.isPrimary && column.isAutoIncrement) {
        formData.value[column.name] = null;
      } else if (column.defaultValue !== null && column.defaultValue !== undefined) {
        if (isDateInput(column.type) && typeof column.defaultValue === 'string') {
          const upperDefault = column.defaultValue.toUpperCase();
          if (upperDefault === 'CURRENT_TIMESTAMP' || upperDefault.startsWith('CURRENT_TIMESTAMP(')) {
            formData.value[column.name] = null;
          } else {
            formData.value[column.name] = column.defaultValue;
          }
        } else {
          formData.value[column.name] = column.defaultValue;
        }
      } else if (column.nullable) {
        formData.value[column.name] = null;
      } else if (isBooleanInput(column.type)) {
        formData.value[column.name] = false;
      } else if (isJsonInput(column.type) || isArrayInput(column.type)) {
        formData.value[column.name] = {};
        jsonText.value[column.name] = '{}';
      } else {
        formData.value[column.name] = '';
      }
    }
  });
}

// 组件卸载时清理
onBeforeUnmount(() => {
  destroyJsonEditors();
});

// 判断输入类型
function isTextInput(type: string): boolean {  
  return !isNumericType(type) && !isBooleanType(type) && !isDateTimeType(type) && !isEnumInput(type);
}

function isNumberInput(type: string): boolean {
  return isNumericType(type);
}

function isDecimalInput(type: string): boolean {
  return isNumericType(type) && (type.toLowerCase().includes('decimal') || type.toLowerCase().includes('numeric'));
}

function isDateInput(type: string): boolean {
  return isDateTimeType(type);
}

function isTextArea(type: string): boolean {
  return isTextType(type);
}

function isEnumInput(type: string): boolean {
  return type.toLowerCase().startsWith('enum');
}

function isBooleanInput(type: string): boolean {
  return isBooleanType(type);
}

function isJsonInput(type: string, inputtype?: string): boolean {
  if(inputtype) {
    console.log(inputtype, type);
  }
  return isJsonType(type);
}

function isArrayInput(type: string): boolean {
  return isArrayType(type);
}

// JSON 验证
function validateJson(columnName: string) {
  try {
    const value = jsonText.value[columnName];
    if (value && value.trim()) {
      const parsed = JSON.parse(value);
      formData.value[columnName] = parsed;
      jsonError.value[columnName] = '';
    } else {
      formData.value[columnName] = null;
      jsonError.value[columnName] = '';
    }
  } catch (error) {
    jsonError.value[columnName] = t('dataEditor.jsonFormatError') + ': ' + (error as Error).message;
  }
}

// JSON 格式化
function formatJson(columnName: string) {
  try {
    const value = jsonText.value[columnName];
    if (value && value.trim()) {
      const parsed = JSON.parse(value);
      const formatted = JSON.stringify(parsed, null, 2);
      
      jsonText.value[columnName] = formatted;
      formData.value[columnName] = parsed;
      jsonError.value[columnName] = '';

      // 更新 CodeMirror 视图
      const view = jsonEditorInstances.value[columnName];
      if (view) {
        view.dispatch({
          changes: {
            from: 0,
            to: view.state.doc.length,
            insert: formatted
          }
        });
      }
    }
  } catch (error) {
    jsonError.value[columnName] = t('dataEditor.jsonFormatError') + ': ' + (error as Error).message;
  }
}

// 获取枚举选项
function getEnumOptions(type: string): string[] {
  const match = type?.match(/enum\((.*)\)/i);
  if (match && match[1]) {
    return match[1].split(',').map((option: string) => {
      return option.trim().replace(/'/g, '');
    });
  }
  return [];
}

// 关闭模态框
function closeModal() {
  loading.value = false;
  emit('close');
}

// 提交表单
async function handleSubmit() {
  try {
    // 文档型（MongoDB）：整份文档以 JSON 提交，按 _id 更新或直接插入
    if (isDocDb.value) {
      let doc: any;
      try {
        doc = JSON.parse(docJson.value);
      } catch (e: any) {
        docJsonError.value = t('dataEditor.docJsonInvalid', { message: e?.message || e });
        return;
      }
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        docJsonError.value = t('dataEditor.docJsonRequired');
        return;
      }
      docJsonError.value = '';
      loading.value = true;
      const response = props.isEdit && props.data
        ? await databaseService.updateData(
            props.connection?.id || '', props.database || '', props.tableName || '',
            doc, undefined, (props.data as any)?._id
          )
        : await databaseService.insertData(
            props.connection?.id || '', props.database || '', props.tableName || '', doc
          );
      loading.value = false;
      if (response?.ret === 0) {
        emit('submit', response);
      } else {
        toast.error(response?.msg || t('tableDetail.operationFailed'));
      }
      return;
    }

    // 验证所有 JSON 字段
    let hasInvalidJson = false;
    props.columns.forEach(column => {
      if (isJsonInput(column.type) || isArrayInput(column.type)) {
        validateJson(column.name);
        if (jsonError.value[column.name]) {
          hasInvalidJson = true;
        }
      }
    });
    
    if (hasInvalidJson) {
      modal.error(t('dataEditor.fixJsonError'));
      return;
    }
    
    loading.value = true;    
    let response;
    
    // 准备提交的数据，过滤掉自增字段和默认值字段
    const submitData: any = {};
    Object.keys(formData.value).forEach(key => {
      const column = props.columns.find(col => col.name === key);
      // 如果列存在且不是自增字段，则包含在提交数据中
      if (!column || !column.isAutoIncrement) {
        const value = formData.value[key];

        // 如果列有默认值且当前值为 null（表示使用默认值），跳过该字段让数据库自动处理
        if (column?.defaultValue !== undefined && column?.defaultValue !== null && value === null) {
          // 但如果是编辑模式且原有数据就是 null，则应该传递 null
          if (!(props.isEdit && props.data && props.data[key] === null)) {
            return;
          }
        }

        // 检查是否是数据库默认时间函数
        if (typeof value === 'string') {
          const upperValue = value.toUpperCase();
          if (upperValue === 'CURRENT_TIMESTAMP' || upperValue.startsWith('CURRENT_TIMESTAMP(')) {
            return;
          }
        }
        // 如果值等于默认值，也跳过该字段
        if (column?.defaultValue !== undefined && column?.defaultValue !== null && value === column.defaultValue) {
          return;
        }
        submitData[key] = value;
      }
    });
    
    if (props.isEdit && props.data) {
      // 更新数据
      const whereClause = getPrimaryKeyWhere();
      response = await databaseService.updateData(
        props.connection?.id || '',
        props.database || '',
        props.tableName || '',
        submitData,
        whereClause
      );
    } else {
      // 插入新数据
      response = await databaseService.insertData(
        props.connection?.id || '',
        props.database || '',
        props.tableName || '',
        submitData
      );
    }
    
    if (response.ret === 0) {
      toast.success(props.isEdit ? t('dataEditor.updateSuccess') : t('dataEditor.insertSuccess'));
      closeModal();
      nextTick(() => {
        emit('submit', response);
      });
    } else {
      loading.value = false;
      modal.error(response.msg, {
        code: response.ret,
        operation: props.isEdit ? 'UPDATE' : 'INSERT',
        table: props.tableName,
        requestData: formData.value
      });
    }
  } catch (error) {
    console.error('提交数据失败:', error);
    const errorMsg = error instanceof Error ? error.message : String(error);
    modal.error(errorMsg, {
      operation: props.isEdit ? 'UPDATE' : 'INSERT',
      table: props.tableName,
      stack: error instanceof Error ? error.stack : undefined
    });
    loading.value = false;
  } 
}

// 获取主键条件
function getPrimaryKeyWhere() {
  const primaryKeys = props.columns.filter(col => col.isPrimary);
  // 无主键的表（日志表、只读视图等）退化为用整行原始值定位，
  // 否则 where 为空对象会被后端判为缺少参数，编辑功能形同虚设。
  const keys = primaryKeys.length > 0 ? primaryKeys : props.columns;
  const whereClause: any = {};

  keys.forEach(key => {
    whereClause[key.name] = props.data?.[key.name];
  });

  return whereClause;
}
</script>

<style scoped>
.modal {
  background-color: rgba(0, 0, 0, 0.5);
}

.modal-dialog {
  max-width: 800px;
}

.form-label {
  font-weight: 500;
  color: var(--db-text-body);
}

.form-control, .form-select {
  border: 1px solid var(--db-border-light);
  border-radius: 6px;
}

.form-control:focus, .form-select:focus {
  border-color: #3b82f6;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1);
}

.modal-header {
  background: linear-gradient(135deg, var(--db-light-color) 0%, var(--db-gray-light) 100%);
  border-bottom: 1px solid var(--db-border);
}

.modal-title {
  color: var(--db-dark-color);
  font-weight: 600;
}

.modal-footer {
  background: var(--db-light-color);
  border-top: 1px solid var(--db-border);
}

.text-danger {
  color: #ef4444;
}

.text-muted {
  color: var(--db-text-muted);
  font-size: 0.875rem;
}

.json-editor .text-muted {
  font-size: 0.75rem;
}

.json-editor :deep(.cm-editor) {
  height: 100%;
}

/* 文档 JSON 编辑器：限高可滚动，与列级 JSON 编辑器一致的 CodeMirror 外观 */
.doc-json-editor {
  max-height: 340px;
  overflow: auto;
  border-radius: 4px;
}

.doc-json-editor :deep(.cm-editor) {
  background: var(--db-bg-soft, transparent);
}
</style>