import { api } from '../api.js';

// 部门管理（对齐手机端 v3.7.40 department_manage_screen + v3.7.41 改名联动）：
//  · 数据契约：{ name, parentId(父部门 _id，空/缺省=根), sort, status('active'/'deleted'),
//    createdAt, updatedAt }；电脑端额外保留 description 字段兼容旧数据（手机端忽略）
//  · 排序：sort 升序，同 sort 按名称；旧数据无 parentId 视为根部门
//  · 环路校验：上级部门不能选择自己或自己的下级
//  · 删除为软删（status='deleted'），有子部门时先提升为一级部门
//  · 改名联动：历史问题记录（hazards.department 名称字符串）同步更新

export default {
  template: `
  <div>
    <h2 class="page-title">部门管理</h2>
    <p class="page-sub">树形组织架构维护，与移动端数据同源；支持层级、排序与改名联动</p>

    <div class="toolbar">
      <el-input v-model="keyword" placeholder="搜索部门名称" clearable style="width:220px" :prefix-icon="Search" />
      <span class="spacer"></span>
      <el-button :icon="Refresh" @click="load">刷新</el-button>
      <el-button type="success" :icon="Plus" @click="openCreate()">新增部门</el-button>
    </div>

    <div class="card">
      <div v-if="!loading" style="padding:2px 4px 10px;color:var(--c-text-soft);font-size:13px">
        共 {{ list.length }} 个部门，{{ rootNodes.length }} 个一级部门。层级支持任意嵌套，用户管理中的「部门」字段与此处对应。
      </div>
      <el-table :key="tableKey" :data="filteredTree" v-loading="loading" row-key="key" border
                default-expand-all :tree-props="{ children: 'children' }"
                empty-text="暂无部门，点右上角「新增部门」创建">
        <el-table-column prop="name" label="部门名称" min-width="260" />
        <el-table-column label="子部门" width="90" align="center">
          <template #default="{row}">
            <span v-if="row.children && row.children.length">{{ row.children.length }}</span>
            <span v-else style="color:var(--c-text-soft)">—</span>
          </template>
        </el-table-column>
        <el-table-column label="说明" min-width="200" show-overflow-tooltip>
          <template #default="{row}">{{ row.description || '—' }}</template>
        </el-table-column>
        <el-table-column prop="sort" label="排序" width="80" align="center" />
        <el-table-column label="创建日期" width="120">
          <template #default="{row}">{{ (row.createdAt || '').slice(0, 10) || '—' }}</template>
        </el-table-column>
        <el-table-column label="操作" width="250" fixed="right">
          <template #default="{row}">
            <el-button text type="success" :icon="Plus" @click="openCreate(row._id)">添加子部门</el-button>
            <el-button text type="primary" :icon="Edit" @click="openEdit(row)">编辑</el-button>
            <el-button text type="danger" :icon="Delete" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-dialog v-model="dialogVisible" :title="editing ? '编辑部门' : '新增部门'" width="440px">
      <el-form :model="form" label-width="90px">
        <el-form-item label="部门名称" required><el-input v-model="form.name" maxlength="30" /></el-form-item>
        <el-form-item label="上级部门">
          <el-select v-model="form.parentId" style="width:100%">
            <el-option label="（无 · 作为一级部门）" value="" />
            <el-option v-for="d in parentOptions" :key="d._id" :label="d.name" :value="d._id" />
          </el-select>
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sort" :min="0" :max="9999" controls-position="right" />
          <span style="margin-left:10px;color:var(--c-text-soft);font-size:12px">数字越小越靠前</span>
        </el-form-item>
        <el-form-item label="说明"><el-input v-model="form.description" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible=false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>`,
  setup() {
    const { ref, reactive, computed } = Vue;
    const { ElMessage, ElMessageBox } = ElementPlus;
    const { Plus, Edit, Delete, Refresh, Search } = ElementPlusIconsVue;

    const list = ref([]);            // 存活部门扁平列表（api 层已滤软删）
    const loading = ref(false);
    const keyword = ref('');
    const tableKey = ref(0);         // 强制重渲染，保证 default-expand-all 对异步数据生效
    const dialogVisible = ref(false);
    const editing = ref(false);
    const saving = ref(false);
    const editingRow = ref(null);
    const form = reactive({ name: '', parentId: '', sort: 0, description: '' });

    async function load() {
      loading.value = true;
      try {
        list.value = await api.departments();
        tableKey.value++;
      } catch (e) { ElMessage.error('加载失败：' + e.message); }
      finally { loading.value = false; }
    }

    // 排序口径对齐手机端：sort 升序，同 sort 按名称
    const sorted = computed(() => [...list.value].sort((a, b) => {
      const s = (Number(a.sort) || 0) - (Number(b.sort) || 0);
      return s !== 0 ? s : String(a.name || '').localeCompare(String(b.name || ''));
    }));
    const byId = computed(() => { const m = {}; sorted.value.forEach(d => { m[d._id] = d; }); return m; });

    // 扁平 → 树：parentId 指向存活部门则挂为其子节点，否则视为根（旧数据无 parentId = 根）
    const rootNodes = computed(() => {
      const nodes = {};
      sorted.value.forEach(d => { nodes[d._id] = { ...d, key: d._id, children: [] }; });
      const roots = [];
      sorted.value.forEach(d => {
        const p = d.parentId && nodes[d.parentId] ? nodes[d.parentId] : null;
        if (p) p.children.push(nodes[d._id]);
        else roots.push(nodes[d._id]);
      });
      // 空子列表删掉，避免 el-table 显示多余的展开箭头
      Object.keys(nodes).forEach(k => { if (!nodes[k].children.length) delete nodes[k].children; });
      return roots;
    });
    // 搜索：命中节点连同其祖先链一起保留
    const filteredTree = computed(() => {
      const kw = keyword.value.trim();
      if (!kw) return rootNodes.value;
      const hit = new Set();
      const walk = (rows) => {
        let any = false;
        rows.forEach(r => {
          const childHit = r.children && r.children.length ? walk(r.children) : false;
          if (childHit || (r.name || '').indexOf(kw) >= 0) { hit.add(r._id); any = true; }
        });
        return any;
      };
      walk(rootNodes.value);
      const keep = (rows) => rows.filter(r => hit.has(r._id)).map(r => ({
        ...r, children: r.children && r.children.length ? keep(r.children) : []
      }));
      return keep(rootNodes.value);
    });
    // 上级部门候选：全部存活部门排除自己（保存时另有环路校验，对齐手机端）
    const parentOptions = computed(() => sorted.value.filter(d => !editingRow.value || d._id !== editingRow.value._id));

    function openCreate(presetParentId) {
      editing.value = false; editingRow.value = null;
      Object.assign(form, { name: '', parentId: presetParentId || '', sort: 0, description: '' });
      dialogVisible.value = true;
    }
    function openEdit(row) {
      editing.value = true; editingRow.value = row;
      Object.assign(form, {
        name: row.name, parentId: row.parentId || '',
        sort: Number(row.sort) || 0, description: row.description || ''
      });
      dialogVisible.value = true;
    }

    // 环路校验：沿 parentId 链向上走，遇到 childId 即成环
    function isDescendantOf(childId, ancestorId) {
      let p = ancestorId;
      const seen = new Set();
      while (p && !seen.has(p)) {
        seen.add(p);
        if (p === childId) return true;
        const d = byId.value[p];
        p = d ? (d.parentId || '') : '';
      }
      return false;
    }

    async function save() {
      const name = String(form.name || '').trim();
      if (!name) { ElMessage.warning('部门名称不能为空'); return; }
      // v3.7.59 防重复：新增/改名均校验同名未删除部门（对齐手机端 v3.7.53 口径）
      const dup = list.value.find(d => d.name === name && d._id !== (editingRow.value && editingRow.value._id)
        && (d.status || 'active') !== 'deleted');
      if (dup) { ElMessage.warning('已存在同名部门「' + name + '」，请直接使用或先删除重名部门'); return; }
      if (editingRow.value && form.parentId) {
        if (form.parentId === editingRow.value._id || isDescendantOf(editingRow.value._id, form.parentId)) {
          ElMessage.warning('上级部门不能选择自己或自己的下级');
          return;
        }
      }
      saving.value = true;
      try {
        const now = new Date().toISOString();
        if (editing.value && editingRow.value) {
          const old = editingRow.value;
          await api.updateDept(old._id, {
            name, parentId: form.parentId || '', sort: Number(form.sort) || 0,
            description: form.description || '', status: old.status || 'active', updatedAt: now
          });
          // 改名联动（对齐手机端 v3.7.41）：hazards.department 同步更新，统计口径一致
          if (old.name !== name) {
            try {
              const n = await api.syncDeptRename(old.name, name);
              ElMessage.success(n > 0 ? '已保存，并同步更新 ' + n + ' 条历史问题' : '已保存');
            } catch (e2) {
              ElMessage.warning('部门已保存，但历史问题同步失败：' + (e2 && e2.message));
            }
          } else {
            ElMessage.success('已保存');
          }
        } else {
          await api.createDept({
            name, parentId: form.parentId || '', sort: Number(form.sort) || 0,
            description: form.description || '', status: 'active', createdAt: now, updatedAt: now
          });
          ElMessage.success('已新增');
        }
        dialogVisible.value = false;
        load();
      } catch (e) { ElMessage.error('保存失败：' + (e && e.message)); }
      finally { saving.value = false; }
    }

    async function remove(row) {
      const children = list.value.filter(d => (d.parentId || '') === row._id);
      const warn = children.length > 0
        ? '该部门下还有 ' + children.length + ' 个子部门，删除后子部门将升级为一级部门。'
        : '确定删除「' + row.name + '」吗？';
      try {
        await ElMessageBox.confirm(warn + ' 删除后可在管理员协助下恢复（软删除）。', '删除部门',
          { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' });
      } catch (e) { return; }
      try {
        const now = new Date().toISOString();
        // 有子部门：先把子部门提升为一级（对齐手机端）
        if (children.length) {
          for (const c of children) await api.updateDept(c._id, { parentId: '', updatedAt: now });
        }
        await api.deleteDept(row._id);
        ElMessage.success('已删除');
        load();
      } catch (e) { ElMessage.error('删除失败：' + (e && e.message)); }
    }

    load();
    return {
      list, loading, keyword, tableKey, dialogVisible, editing, saving, form, load,
      rootNodes, filteredTree, parentOptions,
      openCreate, openEdit, save, remove, Plus, Edit, Delete, Refresh, Search
    };
  }
};
