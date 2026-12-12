<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Cable, Eye, MoreHorizontal, Plus, RefreshCcw, Trash2, Wrench } from '@/icons';
import { credentialsApi } from '@/api/credentials';
import { registriesApi } from '@/api/registries';
import Badge from '@/components/ui/Badge.vue';
import Button from '@/components/ui/Button.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import Dialog from '@/components/ui/Dialog.vue';
import Dropdown from '@/components/ui/Dropdown.vue';
import DropdownItem from '@/components/ui/DropdownItem.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import IconButton from '@/components/ui/IconButton.vue';
import Input from '@/components/ui/Input.vue';
import PaginationBar from '@/components/ui/PaginationBar.vue';
import SearchInput from '@/components/ui/SearchInput.vue';
import Select from '@/components/ui/Select.vue';
import Switch from '@/components/ui/Switch.vue';
import Table from '@/components/ui/Table.vue';
import Textarea from '@/components/ui/Textarea.vue';
import { useErrorDialog } from '@/components/ui/errorDialog';
import { useSuccessToast } from '@/components/ui/toast';
import ConsolePage from '@/components/templates/ConsolePage.vue';
import ListPage from '@/components/templates/ListPage.vue';
import TableDetailLayout from '@/components/templates/TableDetailLayout.vue';
import DetailSection from '@/components/patterns/DetailSection.vue';
import FormField from '@/components/patterns/FormField.vue';
import InfoBar from '@/components/patterns/InfoBar.vue';
import ListCommandBar from '@/components/patterns/ListCommandBar.vue';
import PropertyList from '@/components/patterns/PropertyList.vue';
import TableDetailName from '@/components/patterns/TableDetailName.vue';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import type { CredentialDto } from '@/types/credentials';
import type { ImageRegistryDto, ImageRegistrySaveInput } from '@/types/registries';
import { formatDateTime } from '@/utils/datetime';
import { createLatestRequestGuard, normalizePage } from '@/views/_shared/requestState';

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const notifyError = useErrorDialog();
const notifySuccess = useSuccessToast();

const pageSize = 50;
const registries = ref<ImageRegistryDto[]>([]);
const registryCredentials = ref<CredentialDto[]>([]);
const selectedId = ref(String(route.query.registry ?? ''));
const search = ref(String(route.query.search ?? ''));
const page = ref(normalizePage(route.query.page));
const total = ref(0);
let searchTimer: ReturnType<typeof setTimeout> | undefined;
const listGuard = createLatestRequestGuard();
const loading = ref(false);
const listLoaded = ref(false);
const error = ref('');
const actionError = ref('');
const dialogOpen = ref(false);
const saving = ref(false);
const testingId = ref('');
const editing = ref<ImageRegistryDto | null>(null);
const deleteTarget = ref<ImageRegistryDto | null>(null);
const deleting = ref(false);

function emptyForm(): ImageRegistrySaveInput {
  return {
    name: '',
    prefix: '',
    scheme: 'https',
    insecureSkipVerify: false,
    caCertPem: '',
    credentialId: '',
    mirrorEndpoint: '',
    mirrorScheme: 'https',
    mirrorInsecureSkipVerify: false,
    mirrorCaCertPem: '',
    mirrorCredentialId: '',
  };
}

const form = ref<ImageRegistrySaveInput>(emptyForm());

const selectedRegistry = computed(() => registries.value.find((item) => item.id === selectedId.value) ?? null);
const detailOpen = computed(() => Boolean(selectedId.value));
const isEditingDefault = computed(() => Boolean(editing.value?.isDefault));
const detailTitle = computed(() => selectedRegistry.value?.name ?? t('common.loading'));
const breadcrumbs = computed(() => [
  { label: t('routes.registries.title'), to: '/applications/registries' },
  { label: detailTitle.value },
]);

const schemeOptions = computed(() => [
  { value: 'https', label: 'HTTPS' },
  { value: 'http', label: 'HTTP' },
]);

const credentialOptions = computed(() => [
  { value: '', label: t('registriesPage.authAnonymous') },
  ...registryCredentials.value.map((cred) => ({
    value: cred.id,
    label: cred.username ? `${cred.name} (${cred.username})` : cred.name,
  })),
]);

const columns = computed(() => [
  { key: 'name', label: t('common.name'), width: 'w-64' },
  { key: 'prefix', label: t('registriesPage.prefix') },
  { key: 'auth', label: t('registriesPage.auth'), hideBelow: 'md' as const },
  { key: 'tls', label: t('registriesPage.tls'), nowrap: true, hideBelow: 'lg' as const },
  { key: 'mirror', label: t('registriesPage.mirror'), hideBelow: 'wide' as const },
  { key: 'actions', label: t('common.actions'), align: 'right' as const, nowrap: true },
]);

const listState = computed<'ready' | 'loading' | 'error' | 'empty'>(() => {
  if (!listLoaded.value && !error.value) return 'loading';
  if (loading.value && !registries.value.length) return 'loading';
  if (error.value && !registries.value.length) return 'error';
  if (!loading.value && !error.value && !registries.value.length && !search.value.trim()) return 'empty';
  return 'ready';
});

const formError = computed(() => {
  if (!form.value.name.trim()) return t('registriesPage.validation.nameRequired');
  if (!form.value.prefix.trim()) return t('registriesPage.validation.prefixRequired');
  return '';
});

function tlsSummary(item: ImageRegistryDto) {
  if (item.scheme === 'http') return 'HTTP';
  if (item.insecureSkipVerify) return t('registriesPage.tlsSkipVerify');
  if (item.caCertPem.trim()) return t('registriesPage.tlsCustomCa');
  return 'HTTPS';
}

function authSummary(item: ImageRegistryDto) {
  if (!item.credentialId) return t('registriesPage.authAnonymous');
  if (item.credentialName && item.credentialUsername) return `${item.credentialName} (${item.credentialUsername})`;
  return item.credentialName || item.credentialUsername || item.credentialId;
}

function mirrorAuthSummary(item: ImageRegistryDto) {
  if (!item.mirrorCredentialId) return t('registriesPage.authAnonymous');
  if (item.mirrorCredentialName && item.mirrorCredentialUsername) return `${item.mirrorCredentialName} (${item.mirrorCredentialUsername})`;
  return item.mirrorCredentialName || item.mirrorCredentialUsername || item.mirrorCredentialId;
}

const basicProperties = computed(() => {
  const item = selectedRegistry.value;
  if (!item) return [];
  return [
    { key: 'prefix', label: t('registriesPage.prefix'), value: item.prefix, mono: true },
    { key: 'scheme', label: t('registriesPage.scheme'), value: item.scheme.toUpperCase() },
    { key: 'tls', label: t('registriesPage.tls'), value: tlsSummary(item) },
    { key: 'auth', label: t('registriesPage.auth'), value: authSummary(item) },
    { key: 'updatedAt', label: t('common.updated'), value: formatDateTime(item.updatedAt, t('common.never')) },
  ];
});

const mirrorProperties = computed(() => {
  const item = selectedRegistry.value;
  if (!item || !item.isDefault) return [];
  return [
    { key: 'mirrorEndpoint', label: t('registriesPage.mirrorEndpoint'), value: item.mirrorEndpoint || t('registriesPage.mirrorDirect'), mono: Boolean(item.mirrorEndpoint) },
    ...(item.mirrorEndpoint ? [
      { key: 'mirrorScheme', label: t('registriesPage.scheme'), value: item.mirrorScheme.toUpperCase() },
      { key: 'mirrorTls', label: t('registriesPage.tls'), value: item.mirrorScheme === 'http' ? 'HTTP' : item.mirrorInsecureSkipVerify ? t('registriesPage.tlsSkipVerify') : item.mirrorCaCertPem.trim() ? t('registriesPage.tlsCustomCa') : 'HTTPS' },
      { key: 'mirrorAuth', label: t('registriesPage.auth'), value: mirrorAuthSummary(item) },
    ] : []),
  ];
});

function openDetail(item: ImageRegistryDto) {
  selectedId.value = item.id;
  void router.push({ query: { ...route.query, registry: item.id } });
}

function closeDetail() {
  if (!detailOpen.value) return;
  selectedId.value = '';
  void router.replace({ query: { ...route.query, registry: undefined } });
}

watch(() => route.query.registry, (value) => {
  const next = String(value ?? '');
  if (next !== selectedId.value) selectedId.value = next;
});

async function load() {
  const requestId = listGuard.begin();
  loading.value = true;
  error.value = '';
  const canViewCredentials = !session.ready || session.can('credentials.view');
  try {
    const [pageResult, credsResult] = await Promise.allSettled([
      registriesApi.listPage({ page: page.value, pageSize, q: search.value.trim() || undefined }),
      canViewCredentials ? credentialsApi.list({ usage: 'image_registry' }) : Promise.resolve([] as CredentialDto[]),
    ]);
    if (!listGuard.isCurrent(requestId)) return;
    if (pageResult.status === 'fulfilled') {
      registries.value = pageResult.value.items;
      total.value = pageResult.value.total;
      page.value = pageResult.value.page;
    } else {
      error.value = pageResult.reason instanceof Error ? pageResult.reason.message : t('common.loadFailed');
    }
    if (credsResult.status === 'fulfilled') {
      registryCredentials.value = credsResult.value;
    }
  } catch (err) {
    if (!listGuard.isCurrent(requestId)) return;
    error.value = err instanceof Error ? err.message : t('common.loadFailed');
  } finally {
    if (listGuard.isCurrent(requestId)) {
      loading.value = false;
      listLoaded.value = true;
    }
  }
}

function openCreate() {
  editing.value = null;
  form.value = emptyForm();
  actionError.value = '';
  dialogOpen.value = true;
}

function openEdit(item: ImageRegistryDto) {
  editing.value = item;
  form.value = {
    name: item.name,
    prefix: item.prefix,
    scheme: item.scheme || 'https',
    insecureSkipVerify: item.insecureSkipVerify,
    caCertPem: item.caCertPem || '',
    credentialId: item.credentialId || '',
    mirrorEndpoint: item.mirrorEndpoint || '',
    mirrorScheme: item.mirrorScheme || 'https',
    mirrorInsecureSkipVerify: item.mirrorInsecureSkipVerify,
    mirrorCaCertPem: item.mirrorCaCertPem || '',
    mirrorCredentialId: item.mirrorCredentialId || '',
  };
  actionError.value = '';
  dialogOpen.value = true;
}

async function save() {
  if (formError.value) {
    actionError.value = formError.value;
    return;
  }
  saving.value = true;
  actionError.value = '';
  try {
    const payload: ImageRegistrySaveInput = {
      name: form.value.name.trim(),
      prefix: form.value.prefix.trim(),
      scheme: form.value.scheme,
      insecureSkipVerify: form.value.scheme === 'https' ? form.value.insecureSkipVerify : false,
      caCertPem: form.value.scheme === 'https' ? form.value.caCertPem.trim() : '',
      credentialId: form.value.credentialId,
      mirrorEndpoint: isEditingDefault.value ? form.value.mirrorEndpoint.trim() : '',
      mirrorScheme: isEditingDefault.value ? form.value.mirrorScheme : 'https',
      mirrorInsecureSkipVerify: isEditingDefault.value && form.value.mirrorScheme === 'https' ? form.value.mirrorInsecureSkipVerify : false,
      mirrorCaCertPem: isEditingDefault.value && form.value.mirrorScheme === 'https' ? form.value.mirrorCaCertPem.trim() : '',
      mirrorCredentialId: isEditingDefault.value && form.value.mirrorEndpoint.trim() ? form.value.mirrorCredentialId : '',
    };
    const saved = editing.value
      ? await registriesApi.update(editing.value.id, payload)
      : await registriesApi.create(payload);
    dialogOpen.value = false;
    notifySuccess(t('common.saved'));
    await load();
    if (selectedId.value === saved.id) selectedId.value = saved.id;
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : t('common.saveFailed');
  } finally {
    saving.value = false;
  }
}

async function testConnection(item: ImageRegistryDto) {
  testingId.value = item.id;
  try {
    const result = await registriesApi.test(item.id);
    if (result.ok) {
      notifySuccess(t('registriesPage.testPassed', { latency: result.primary.latencyMs }));
    } else {
      const detail = result.mirror && !result.mirror.ok
        ? `${result.mirror.endpoint}: ${result.mirror.error || t('common.failed')}`
        : `${result.primary.endpoint}: ${result.primary.error || t('common.failed')}`;
      notifyError(t('registriesPage.testFailed'), detail);
    }
  } catch (err) {
    notifyError(err instanceof Error ? err.message : t('registriesPage.testFailed'), err);
  } finally {
    testingId.value = '';
  }
}

async function confirmDelete() {
  if (!deleteTarget.value) return;
  deleting.value = true;
  try {
    await registriesApi.remove(deleteTarget.value.id);
    if (selectedId.value === deleteTarget.value.id) closeDetail();
    deleteTarget.value = null;
    notifySuccess(t('common.deleted'));
    await load();
  } catch (err) {
    notifyError(err instanceof Error ? err.message : t('common.deleteFailed'), err);
  } finally {
    deleting.value = false;
  }
}

watch(search, () => {
  void router.replace({ query: { ...route.query, search: search.value || undefined } });
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (page.value !== 1) page.value = 1;
    else void load();
  }, 240);
});

watch(page, () => {
  void router.replace({ query: { ...route.query, page: page.value > 1 ? String(page.value) : undefined } });
  void load();
});

onMounted(() => { void load(); });
onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
  listGuard.invalidate();
});
</script>

<template>
  <TableDetailLayout class="h-full" :has-detail="detailOpen">
    <template #list>
      <ConsolePage width="content" :title="t('routes.registries.title')">
        <ListPage :state="listState">
          <template #toolbar>
            <ListCommandBar :label="t('routes.registries.title')">
              <template #search>
                <SearchInput v-model="search" clearable :placeholder="t('registriesPage.searchPlaceholder')" :label="t('common.search')" :clear-label="t('common.clearSearch')" />
              </template>
              <template #actions>
                <div class="flex w-full flex-nowrap items-center gap-2 overflow-x-auto sm:w-auto sm:flex-wrap sm:justify-end">
                  <Button size="sm" :loading="loading" @click="load"><RefreshCcw />{{ t('common.refresh') }}</Button>
                  <Button
                    v-permission="'registries.manage'"
                    data-perm-anchor="registries.manage.create"
                    variant="primary"
                    size="sm"
                    @click="openCreate"
                  >
                    <Plus />{{ t('common.add') }}
                  </Button>
                </div>
              </template>
            </ListCommandBar>
          </template>

          <template #loading>
            <Table class="h-full max-lg:max-h-list" :columns="columns" :rows="[]" :loading="true" :loading-label="t('common.loading')" />
          </template>

          <template #error>
            <EmptyState variant="page" :title="t('common.loadFailed')" :description="error">
              <template #actions>
                <Button size="sm" :loading="loading" @click="load"><RefreshCcw />{{ t('common.retry') }}</Button>
              </template>
            </EmptyState>
          </template>

          <template #empty>
            <EmptyState variant="page" :title="t('registriesPage.emptyTitle')" />
          </template>

          <Table
            class="h-full max-lg:max-h-list"
            :columns="columns"
            :rows="registries"
            row-key="id"
            :active-key="selectedId"
            :loading="loading && !registries.length"
            :loading-label="t('common.loading')"
          >
            <template #name="{ row }">
              <div class="flex items-center gap-2">
                <TableDetailName class="max-w-52" :name="row.name" :label="t('common.openDetails', { name: row.name })" @click="openDetail(row)" />
                <Badge v-if="row.isDefault" tone="info">{{ t('registriesPage.defaultBadge') }}</Badge>
              </div>
            </template>
            <template #prefix="{ row }">
              <span class="font-mono text-caption text-foreground">{{ row.prefix }}</span>
            </template>
            <template #auth="{ row }">
              <span class="text-caption" :class="row.credentialId ? 'text-foreground' : 'text-muted-foreground'">{{ authSummary(row) }}</span>
            </template>
            <template #tls="{ row }">
              <Badge :tone="row.scheme === 'http' || row.insecureSkipVerify ? 'warning' : 'neutral'">{{ tlsSummary(row) }}</Badge>
            </template>
            <template #mirror="{ row }">
              <span v-if="row.isDefault && row.mirrorEndpoint" class="font-mono text-caption text-foreground">{{ row.mirrorEndpoint }}</span>
              <span v-else class="text-caption text-muted-foreground">-</span>
            </template>
            <template #actions="{ row }">
              <div class="flex items-center justify-end gap-1">
                <Button size="sm" variant="secondary" @click="openDetail(row)"><Eye />{{ t('common.details') }}</Button>
                <Button
                  v-permission="'registries.manage'"
                  variant="ghost"
                  size="sm"
                  class="max-wide:hidden"
                  :loading="testingId === row.id"
                  @click="testConnection(row)"
                >
                  <Cable />{{ t('registriesPage.test') }}
                </Button>
                <Dropdown align="right">
                  <template #trigger>
                    <IconButton :label="t('common.moreActions')" size="sm"><MoreHorizontal /></IconButton>
                  </template>
                  <DropdownItem v-permission="'registries.manage'" @click="testConnection(row)"><Cable />{{ t('registriesPage.test') }}</DropdownItem>
                  <DropdownItem v-permission="'registries.manage'" @click="openEdit(row)"><Wrench />{{ t('common.edit') }}</DropdownItem>
                  <DropdownItem
                    v-if="!row.isDefault"
                    v-permission="'registries.manage'"
                    tone="danger"
                    @click="deleteTarget = row"
                  >
                    <Trash2 />{{ t('common.delete') }}
                  </DropdownItem>
                </Dropdown>
              </div>
            </template>
            <template #empty>
              <EmptyState :title="t('registriesPage.emptyTitle')" />
            </template>
          </Table>

          <template #footer>
            <PaginationBar
              v-if="total > pageSize"
              :page="page"
              :page-size="pageSize"
              :total="total"
              :previous-label="t('common.previous')"
              :next-label="t('common.next')"
              @update:page="page = $event"
            />
          </template>
        </ListPage>
      </ConsolePage>
    </template>

    <template #detail>
      <ConsolePage width="content" :title="detailTitle" :breadcrumbs="breadcrumbs">
        <template #actions>
          <div v-if="selectedRegistry" class="flex flex-wrap items-center gap-2">
            <Button v-permission="'registries.manage'" variant="secondary" size="sm" :loading="testingId === selectedRegistry.id" @click="testConnection(selectedRegistry)">
              <Cable />{{ t('registriesPage.test') }}
            </Button>
            <Button v-permission="'registries.manage'" variant="secondary" size="sm" @click="openEdit(selectedRegistry)">
              <Wrench />{{ t('common.edit') }}
            </Button>
            <Button v-if="!selectedRegistry.isDefault" v-permission="'registries.manage'" variant="danger" size="sm" @click="deleteTarget = selectedRegistry">
              <Trash2 />{{ t('common.delete') }}
            </Button>
          </div>
        </template>

        <div v-if="selectedRegistry" class="grid gap-4">
          <DetailSection :title="t('registriesPage.sectionBasic')">
            <PropertyList :items="basicProperties" />
          </DetailSection>

          <DetailSection v-if="selectedRegistry.isDefault" :title="t('registriesPage.sectionMirror')">
            <PropertyList :items="mirrorProperties" />
          </DetailSection>
        </div>
      </ConsolePage>
    </template>
  </TableDetailLayout>

  <Dialog
    v-model:open="dialogOpen"
    :title="editing ? t('registriesPage.editTitle') : t('registriesPage.createTitle')"
    :close-label="t('common.close')"
    size="default"
  >
    <div class="grid gap-3">
      <InfoBar v-if="actionError" tone="danger">{{ actionError }}</InfoBar>
      <FormField :label="t('common.name')" required>
        <template #default="{ id, invalid }">
          <Input :id="id" v-model="form.name" :invalid="invalid" :placeholder="t('registriesPage.namePlaceholder')" />
        </template>
      </FormField>
      <FormField :label="t('registriesPage.prefix')" required>
        <template #default="{ id, invalid }">
          <Input
            :id="id"
            v-model="form.prefix"
            :invalid="invalid"
            :disabled="isEditingDefault"
            :placeholder="t('registriesPage.prefixPlaceholder')"
          />
        </template>
      </FormField>
      <div class="grid gap-3 sm:grid-cols-2">
        <FormField :label="t('registriesPage.scheme')">
          <template #default="{ id }">
            <Select :id="id" v-model="form.scheme" :options="schemeOptions" />
          </template>
        </FormField>
        <FormField :label="t('registriesPage.auth')">
          <template #default="{ id }">
            <Select :id="id" v-model="form.credentialId" :options="credentialOptions" />
          </template>
        </FormField>
      </div>
      <template v-if="form.scheme === 'https'">
        <div class="flex items-center justify-between gap-3 py-1">
          <span class="text-body text-foreground">{{ t('registriesPage.insecureSkipVerify') }}</span>
          <Switch v-model="form.insecureSkipVerify" :label="t('registriesPage.insecureSkipVerify')" />
        </div>
        <FormField :label="t('registriesPage.caCertPem')">
          <template #default="{ id }">
            <Textarea :id="id" v-model="form.caCertPem" :rows="4" :placeholder="t('registriesPage.caCertPlaceholder')" />
          </template>
        </FormField>
      </template>

      <template v-if="isEditingDefault">
        <div class="border-t border-stroke pt-3">
          <p class="m-0 mb-2 text-body-strong text-foreground">{{ t('registriesPage.sectionMirror') }}</p>
          <div class="grid gap-3">
            <FormField :label="t('registriesPage.mirrorEndpoint')">
              <template #default="{ id }">
                <Input :id="id" v-model="form.mirrorEndpoint" :placeholder="t('registriesPage.mirrorPlaceholder')" />
              </template>
            </FormField>
            <template v-if="form.mirrorEndpoint.trim()">
              <div class="grid gap-3 sm:grid-cols-2">
                <FormField :label="t('registriesPage.scheme')">
                  <template #default="{ id }">
                    <Select :id="id" v-model="form.mirrorScheme" :options="schemeOptions" />
                  </template>
                </FormField>
                <FormField :label="t('registriesPage.auth')">
                  <template #default="{ id }">
                    <Select :id="id" v-model="form.mirrorCredentialId" :options="credentialOptions" />
                  </template>
                </FormField>
              </div>
              <template v-if="form.mirrorScheme === 'https'">
                <div class="flex items-center justify-between gap-3 py-1">
                  <span class="text-body text-foreground">{{ t('registriesPage.insecureSkipVerify') }}</span>
                  <Switch v-model="form.mirrorInsecureSkipVerify" :label="t('registriesPage.insecureSkipVerify')" />
                </div>
                <FormField :label="t('registriesPage.caCertPem')">
                  <template #default="{ id }">
                    <Textarea :id="id" v-model="form.mirrorCaCertPem" :rows="4" :placeholder="t('registriesPage.caCertPlaceholder')" />
                  </template>
                </FormField>
              </template>
            </template>
          </div>
        </div>
      </template>
    </div>
    <template #footer>
      <div class="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" @click="dialogOpen = false">{{ t('common.cancel') }}</Button>
        <Button variant="primary" :loading="saving" @click="save">{{ t('common.save') }}</Button>
      </div>
    </template>
  </Dialog>

  <ConfirmDialog
    :open="Boolean(deleteTarget)"
    :title="t('registriesPage.deleteTitle')"
    :description="deleteTarget ? t('registriesPage.deleteConfirm', { name: deleteTarget.name }) : ''"
    tone="danger"
    :confirm-label="t('common.delete')"
    :cancel-label="t('common.cancel')"
    :checkbox-label="t('serversPage.confirmCheckbox')"
    :loading="deleting"
    @update:open="(value) => { if (!value) deleteTarget = null; }"
    @cancel="deleteTarget = null"
    @confirm="confirmDelete"
  />
</template>
