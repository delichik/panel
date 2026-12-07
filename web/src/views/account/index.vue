<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ClipboardList, Eye, Plus, RefreshCcw, Trash2 } from '@/icons';
import { accessCredentialsApi, type AccessCredential, type AccessCredentialCreated as CreatedCredential } from '@/api/access';
import Badge from '@/components/ui/Badge.vue';
import Button from '@/components/ui/Button.vue';
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue';
import Dialog from '@/components/ui/Dialog.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import IconButton from '@/components/ui/IconButton.vue';
import Input from '@/components/ui/Input.vue';
import NumberBox from '@/components/ui/NumberBox.vue';
import RadioButton from '@/components/ui/RadioButton.vue';
import Checkbox from '@/components/ui/Checkbox.vue';
import Table from '@/components/ui/Table.vue';
import { useErrorDialog } from '@/components/ui/errorDialog';
import { useSuccessToast } from '@/components/ui/toast';
import ConsolePage from '@/components/templates/ConsolePage.vue';
import FormField from '@/components/patterns/FormField.vue';
import InfoBar from '@/components/patterns/InfoBar.vue';
import PropertyList, { type PropertyListItem } from '@/components/patterns/PropertyList.vue';
import SettingsCard from '@/components/patterns/SettingsCard.vue';
import SettingsSection from '@/components/patterns/SettingsSection.vue';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { formatCountdown, formatDateTime, remainingSeconds } from '@/utils/datetime';

const { t } = useI18n();
const session = useSessionStore();
const notifyError = useErrorDialog();
const notifySuccess = useSuccessToast();

const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const savingPassword = ref(false);
const passwordError = ref('');

const credentials = ref<AccessCredential[]>([]);
const credentialsLoading = ref(false);
const credentialsError = ref('');
const createOpen = ref(false);
const creating = ref(false);
const created = ref<CreatedCredential | null>(null);
const note = ref('');
const minutes = ref(15);
const scope = ref<'readonly' | 'readwrite'>('readonly');
const allowManagement = ref(false);
const allowSecrets = ref(false);
const revokeTarget = ref<AccessCredential | null>(null);
const viewTarget = ref<AccessCredential | null>(null);
const viewedToken = ref('');
const viewingToken = ref(false);

const canManageAccess = computed(() => session.canAny(['access.users.manage', 'access.roles.manage', 'access.credentials.manage']));
const canReadSecrets = computed(() => session.canAny(['secrets.read', 'keyassets.export']));
const isTempCredential = computed(() => session.authKind === 'credential');
const nowMs = ref(Date.now());
let countdownTimer: number | undefined;
let autoRefreshingExpired = false;

const actingUserLabel = computed(() => {
  const display = session.displayName.trim();
  const username = session.username.trim();
  if (display && username && display !== username) return `${display} (${username})`;
  return display || username || '—';
});
const sessionRemainingLabel = computed(() => {
  const secs = remainingSeconds(session.expiresAt, nowMs.value);
  return secs > 0
    ? t('layout.tempCredential.remaining', { time: formatCountdown(secs) })
    : t('account.credentials.statusValue.expired');
});

function formatCredentialOwner(row: AccessCredential) {
  const display = (row.displayName ?? '').trim();
  const username = (row.username ?? '').trim();
  if (display && username && display !== username) return `${display} (${username})`;
  return display || username || actingUserLabel.value;
}

function formatCredentialLabel(row: AccessCredential) {
  return row.note.trim() || row.tokenPrefix;
}

function formatCredentialRemaining(row: AccessCredential) {
  if (row.status !== 'active') return '—';
  const secs = remainingSeconds(row.expiresAt, nowMs.value);
  if (secs <= 0) return t('account.credentials.statusValue.expired');
  return t('layout.tempCredential.remaining', { time: formatCountdown(secs) });
}

watch(createOpen, (open) => {
  if (!open) created.value = null;
});

const credentialColumns = computed(() => [
  { key: 'note', label: t('account.credentials.note') },
  { key: 'actingUser', label: t('account.credentials.actingUser') },
  { key: 'scope', label: t('account.credentials.scope') },
  { key: 'status', label: t('common.status') },
  { key: 'remaining', label: t('account.credentials.remaining') },
  { key: 'expiresAt', label: t('account.credentials.expiresAt') },
  { key: 'actions', label: '', align: 'right' as const },
]);

async function savePassword() {
  passwordError.value = '';
  if (!currentPassword.value || !newPassword.value) {
    passwordError.value = t('auth.changePasswordRequiredFields');
    return;
  }
  if (newPassword.value.length < 8) {
    passwordError.value = t('auth.newPasswordTooShort');
    return;
  }
  if (newPassword.value !== confirmPassword.value) {
    passwordError.value = t('auth.passwordsDoNotMatch');
    return;
  }
  savingPassword.value = true;
  try {
    await session.updateAccount({ currentPassword: currentPassword.value, newPassword: newPassword.value });
    notifySuccess(t('auth.passwordChangedRelogin'));
    window.location.assign('/login?changed=1');
  } catch (err) {
    notifyError(err instanceof Error ? err.message : t('auth.changePasswordFailed'), err);
  } finally {
    savingPassword.value = false;
  }
}

const profileItems = computed<PropertyListItem[]>(() => [
  { key: 'username', label: t('auth.username'), value: session.user?.username || '—' },
  { key: 'displayName', label: t('access.users.displayName'), value: session.user?.displayName || '—' },
  { key: 'roles', label: t('account.profile.roles'), value: session.roles.map((role) => role.name).join(', ') || '—' },
]);

async function loadCredentials() {
  credentialsLoading.value = true;
  credentialsError.value = '';
  try {
    credentials.value = (await accessCredentialsApi.list()).items;
  } catch (err) {
    // 区块加载失败走就地错误态 + 重试，不弹全局错误 Dialog（UI-SHELL-031/065）。
    credentialsError.value = err instanceof Error ? err.message : t('account.credentials.loadFailed');
  } finally {
    credentialsLoading.value = false;
  }
}

function openCreate() {
  note.value = '';
  minutes.value = 15;
  scope.value = 'readonly';
  allowManagement.value = false;
  allowSecrets.value = false;
  created.value = null;
  createOpen.value = true;
}

async function createCredential() {
  creating.value = true;
  try {
    created.value = await accessCredentialsApi.create({
      note: note.value.trim(),
      expiresInSeconds: Math.min(120, Math.max(1, minutes.value)) * 60,
      scope: scope.value,
      allowManagement: scope.value === 'readwrite' && allowManagement.value,
      allowSecrets: canReadSecrets.value && allowSecrets.value,
    });
    await loadCredentials();
  } catch (err) {
    notifyError(err instanceof Error ? err.message : t('account.credentials.createFailed'), err);
  } finally {
    creating.value = false;
  }
}

async function openViewToken(row: AccessCredential) {
  viewTarget.value = row;
  viewedToken.value = '';
  viewingToken.value = true;
  try {
    const res = await accessCredentialsApi.revealToken(row.id);
    viewedToken.value = res.token;
  } catch (err) {
    viewTarget.value = null;
    notifyError(err instanceof Error ? err.message : t('account.credentials.revealFailed'), err);
  } finally {
    viewingToken.value = false;
  }
}

async function copyTokenValue(value: string) {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    notifySuccess(t('common.copied'));
  } catch {
    // Clipboard access may be denied; the token stays selectable in the field.
  }
}

async function revoke() {
  if (!revokeTarget.value) return;
  try {
    await accessCredentialsApi.revoke(revokeTarget.value.id);
    notifySuccess(t('account.credentials.revoked'));
  } catch (err) {
    notifyError(err instanceof Error ? err.message : t('account.credentials.revokeFailed'), err);
  } finally {
    revokeTarget.value = null;
    await loadCredentials();
  }
}

onMounted(() => {
  void loadCredentials();
  countdownTimer = window.setInterval(() => {
    nowMs.value = Date.now();
    const hasNewlyExpired = credentials.value.some(
      (item) => item.status === 'active' && remainingSeconds(item.expiresAt, nowMs.value) === 0,
    );
    if (hasNewlyExpired && !autoRefreshingExpired && !credentialsLoading.value) {
      autoRefreshingExpired = true;
      void loadCredentials().finally(() => {
        autoRefreshingExpired = false;
      });
    }
  }, 1000);
});

onBeforeUnmount(() => {
  window.clearInterval(countdownTimer);
});
</script>

<template>
  <ConsolePage :title="t('routes.account.title')" :description="t('account.description')">
    <div class="grid gap-6 pb-4">
      <InfoBar v-if="isTempCredential" tone="warning">
        {{ t('account.credentialSession.notice', {
          user: actingUserLabel,
          scope: t(`account.credentials.scopeValue.${session.credentialScope || 'readonly'}`),
          remaining: sessionRemainingLabel,
        }) }}
      </InfoBar>

      <SettingsSection :title="t('account.profile.title')" :description="t('account.profile.description')">
        <PropertyList :items="profileItems" :columns="3" />
      </SettingsSection>

      <SettingsSection v-if="!isTempCredential" :title="t('account.password.title')" :description="t('account.password.description')">
        <SettingsCard>
          <form class="grid max-w-lg gap-4" @submit.prevent="savePassword">
            <FormField :label="t('auth.currentPassword')">
              <template #default="{ id, describedBy, invalid }">
                <Input :id="id" v-model="currentPassword" type="password" autocomplete="current-password" :aria-describedby="describedBy" :invalid="invalid" />
              </template>
            </FormField>
            <FormField :label="t('auth.newPassword')">
              <template #default="{ id, describedBy, invalid }">
                <Input :id="id" v-model="newPassword" type="password" autocomplete="new-password" :aria-describedby="describedBy" :invalid="invalid" />
              </template>
            </FormField>
            <FormField :label="t('auth.confirmPassword')">
              <template #default="{ id, describedBy, invalid }">
                <Input :id="id" v-model="confirmPassword" type="password" autocomplete="new-password" :aria-describedby="describedBy" :invalid="invalid" />
              </template>
            </FormField>
            <InfoBar v-if="passwordError" tone="danger">{{ passwordError }}</InfoBar>
            <div>
              <Button type="submit" variant="primary" :loading="savingPassword">{{ t('common.save') }}</Button>
            </div>
          </form>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection :title="t('account.credentials.title')" :description="t('account.credentials.description')">
        <template #actions>
          <Button size="sm" variant="secondary" :loading="credentialsLoading" @click="loadCredentials">
            <RefreshCcw />{{ t('common.refresh') }}
          </Button>
          <Button v-if="!isTempCredential" size="sm" variant="primary" @click="openCreate">
            <Plus />{{ t('account.credentials.create') }}
          </Button>
        </template>

        <EmptyState v-if="credentialsError && !credentials.length" variant="inset" :title="t('common.loadFailed')" :description="credentialsError">
          <template #actions>
            <Button size="sm" :loading="credentialsLoading" @click="loadCredentials"><RefreshCcw />{{ t('common.retry') }}</Button>
          </template>
        </EmptyState>

        <template v-else>
          <div v-if="credentialsError" class="px-4 py-3">
            <InfoBar tone="warning">
              <div class="flex flex-wrap items-center gap-2">
                <span>{{ credentialsError }}</span>
                <Button size="sm" variant="secondary" :loading="credentialsLoading" @click="loadCredentials">{{ t('common.retry') }}</Button>
              </div>
            </InfoBar>
          </div>
          <Table
            :framed="false"
            :columns="credentialColumns"
            :rows="credentials"
            row-key="id"
            :loading="credentialsLoading && !credentials.length"
            :loading-label="t('common.loading')"
          >
            <template #note="{ row }">
              <div class="grid gap-0.5">
                <span>{{ row.note || '—' }}</span>
                <span class="font-mono text-caption text-muted-foreground">{{ row.tokenPrefix }}…</span>
              </div>
            </template>
            <template #actingUser="{ row }">{{ formatCredentialOwner(row) }}</template>
            <template #scope="{ row }">{{ t(`account.credentials.scopeValue.${row.scope}`) }}</template>
            <template #status="{ row }">
              <Badge :tone="row.status === 'active' ? 'success' : 'neutral'">
                {{ t(`account.credentials.statusValue.${row.status}`) }}
              </Badge>
            </template>
            <template #remaining="{ row }">{{ formatCredentialRemaining(row) }}</template>
            <template #expiresAt="{ row }">{{ formatDateTime(row.expiresAt) }}</template>
            <template #actions="{ row }">
              <div class="flex items-center justify-end gap-1">
                <IconButton
                  v-if="!isTempCredential && row.canRevealToken"
                  :label="t('account.credentials.viewToken')"
                  @click="openViewToken(row)"
                >
                  <Eye />
                </IconButton>
                <IconButton
                  :label="t('account.credentials.revoke')"
                  :disabled="row.status !== 'active' || (isTempCredential && session.credentialScope === 'readonly')"
                  @click="revokeTarget = row"
                >
                  <Trash2 />
                </IconButton>
              </div>
            </template>
            <template #empty>
              <EmptyState variant="inset" :title="t('account.credentials.empty')" />
            </template>
          </Table>
        </template>
      </SettingsSection>
    </div>

    <Dialog v-model:open="createOpen" :title="t('account.credentials.createTitle')" width="wide">
      <div class="grid gap-4">
        <template v-if="!created">
          <FormField :label="t('account.credentials.note')">
            <template #default="{ id, describedBy, invalid }">
              <Input
                :id="id"
                v-model="note"
                :maxlength="200"
                :placeholder="t('account.credentials.notePlaceholder')"
                :aria-describedby="describedBy"
                :invalid="invalid"
              />
            </template>
          </FormField>
          <FormField :label="t('account.credentials.expiry')">
            <template #default="{ id, describedBy, invalid }">
              <NumberBox :id="id" v-model="minutes" :min="1" :max="120" :aria-describedby="describedBy" :invalid="invalid" />
            </template>
          </FormField>
          <div class="grid gap-2">
            <span class="text-sm font-medium text-foreground">{{ t('account.credentials.scope') }}</span>
            <RadioButton v-model="scope" value="readonly" :label="t('account.credentials.scopeValue.readonly')" />
            <RadioButton v-model="scope" value="readwrite" :label="t('account.credentials.scopeValue.readwrite')" />
          </div>
          <template v-if="canReadSecrets">
            <Checkbox v-model="allowSecrets" :label="t('account.credentials.allowSecrets')" />
          </template>
          <template v-if="canManageAccess">
            <Checkbox v-model="allowManagement" :disabled="scope !== 'readwrite'" :label="t('account.credentials.allowManagement')" />
            <InfoBar tone="warning">{{ t('account.credentials.allowManagementHint') }}</InfoBar>
          </template>
        </template>
        <template v-else>
          <div class="flex gap-2">
            <Input :model-value="created.token" readonly class="font-mono" />
            <IconButton :label="t('common.copy')" @click="copyTokenValue(created.token)"><ClipboardList /></IconButton>
          </div>
          <p class="m-0 text-xs text-muted-foreground">{{ t('account.credentials.expiresAt') }}: {{ formatDateTime(created.expiresAt) }}</p>
        </template>
      </div>
      <template #footer>
        <Button v-if="created" variant="primary" @click="createOpen = false">{{ t('common.close') }}</Button>
        <template v-else>
          <Button @click="createOpen = false">{{ t('common.cancel') }}</Button>
          <Button variant="primary" :loading="creating" @click="createCredential">{{ t('common.create') }}</Button>
        </template>
      </template>
    </Dialog>

    <Dialog
      :open="Boolean(viewTarget)"
      :title="t('account.credentials.viewTokenTitle')"
      width="wide"
      @update:open="(open) => { if (!open) { viewTarget = null; viewedToken = ''; } }"
    >
      <div class="grid gap-3">
        <div class="flex gap-2">
          <Input :model-value="viewingToken ? t('common.loading') : viewedToken" readonly class="font-mono" />
          <IconButton :label="t('common.copy')" :disabled="viewingToken || !viewedToken" @click="copyTokenValue(viewedToken)"><ClipboardList /></IconButton>
        </div>
        <p v-if="viewTarget" class="m-0 text-xs text-muted-foreground">
          {{ t('account.credentials.expiresAt') }}: {{ formatDateTime(viewTarget.expiresAt) }}
        </p>
      </div>
      <template #footer>
        <Button variant="primary" @click="viewTarget = null; viewedToken = ''">{{ t('common.close') }}</Button>
      </template>
    </Dialog>

    <ConfirmDialog
      :open="Boolean(revokeTarget)"
      tone="danger"
      :title="t('account.credentials.revokeTitle')"
      :description="revokeTarget ? t('account.credentials.revokeConfirm', { name: formatCredentialLabel(revokeTarget) }) : ''"
      :impact="revokeTarget ? t('account.credentials.revokeConfirm', { name: formatCredentialLabel(revokeTarget) }) : ''"
      :confirm-label="t('account.credentials.revoke')"
      :cancel-label="t('common.cancel')"
      checkbox-label=""
      @update:open="(open) => { if (!open) revokeTarget = null; }"
      @confirm="revoke"
    />
  </ConsolePage>
</template>
