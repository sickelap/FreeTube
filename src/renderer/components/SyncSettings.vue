<template>
  <FtSettingsSection
    :title="$t('Settings.Sync Settings.Sync Settings')"
  >
    <FtFlexBox>
      <FtToggleSwitch
        :label="$t('Settings.Sync Settings.Enable')"
        :default-value="syncEnable"
        @change="updateSyncEnable"
      />
    </FtFlexBox>
    <template v-if="syncEnable">
      <FtFlexBox>
        <FtToggleSwitch
          :label="$t('Settings.Sync Settings.Subscriptions')"
          compact
          :default-value="syncSubscriptions"
          @change="updateSyncSubscriptions"
        />
        <FtToggleSwitch
          :label="$t('Settings.Sync Settings.Watch History')"
          compact
          :default-value="syncWatchHistory"
          @change="updateSyncWatchHistory"
        />
      </FtFlexBox>
      <br>
      <div>
        <FtInput
          :placeholder="$t('Settings.Sync Settings.WebDav Base Url')"
          :show-action-button="false"
          show-label
          :value="syncWebDavUrl"
          @input="updateSyncWebDavUrl"
        />
      </div>
      <div>
        <FtInput
          :placeholder="$t('Settings.Sync Settings.WebDav Sync Path')"
          :show-action-button="false"
          show-label
          :value="syncWebDavPath"
          @input="updateSyncWebDavPath"
        />
      </div>
      <FtFlexBox>
        <FtToggleSwitch
          :label="$t('Settings.Sync Settings.WebDav Use Auth')"
          :default-value="syncWebDavUseAuth"
          @change="updateSyncWebDavUseAuth"
        />
      </FtFlexBox>
    </template>
    <template
      :v-if="syncWebDavUseAuth && syncEnable"
    >
      <div>
        <FtInput
          :placeholder="$t('Settings.Sync Settings.WebDav Username')"
          :show-action-button="false"
          show-label
          :value="syncWebDavUsername"
          @input="updateSyncWebDavUsername"
        />
      </div>
      <div>
        <FtInput
          :placeholder="$t('Settings.Sync Settings.WebDav Password')"
          :show-action-button="true"
          input-type="password"
          show-label
          :value="syncWebDavPassword"
          @input="updateSyncWebDavPassword"
        />
      </div>
    </template>
    <template
      :v-if="syncEnable"
    >
      <FtFlexBox>
        <FtButton
          :v-if="!syncEnabled"
          :label="$t('Settings.Sync Settings.Test Sync')"
          @click="testSync"
        />
        <p
          :v-if="syncEnabled"
        >
          {{ $t('Settings.Sync Settings.WebDav Sync Active') }}
        </p>
      </FtFlexBox>
    </template>
  </FtSettingsSection>
</template>

<script setup>
import { computed } from 'vue'
import * as webdav from 'webdav'

import FtButton from './FtButton/FtButton.vue'
import FtFlexBox from './ft-flex-box/ft-flex-box.vue'
import FtInput from './FtInput/FtInput.vue'
import FtSettingsSection from './FtSettingsSection/FtSettingsSection.vue'
import FtToggleSwitch from './FtToggleSwitch/FtToggleSwitch.vue'

import store from '../store/index'

/** @type {import('vue').ComputedRef<boolean>} */
const syncEnable = computed(() => store.getters.getSyncEnable)
/** @type {import('vue').ComputedRef<boolean>} */
const syncEnabled = computed(() => store.getters.getSyncEnabled)
/** @type {import('vue').ComputedRef<boolean>} */
const syncSubscriptions = computed(() => store.getters.getSyncSubscriptions)
/** @type {import('vue').ComputedRef<boolean>} */
const syncWatchHistory = computed(() => store.getters.getSyncWatchHistory)
/** @type {import('vue').ComputedRef<string>} */
const syncWebDavUrl = computed(() => store.getters.getSyncWebDavUrl)
/** @type {import('vue').ComputedRef<string>} */
const syncWebDavPath = computed(() => store.getters.getSyncWebDavPath)
/** @type {import('vue').ComputedRef<boolean>} */
const syncWebDavUseAuth = computed(() => store.getters.getSyncWebDavUseAuth)
/** @type {import('vue').ComputedRef<string>} */
const syncWebDavUsername = computed(() => store.getters.getSyncWebDavUsername)
/** @type {import('vue').ComputedRef<string>} */
const syncWebDavPassword = computed(() => store.getters.getSyncWebDavPassword)

/**
 * @param {boolean} value
 */
function updateSyncEnable(value) {
  store.dispatch('updateSyncEnable', value)
  testSync()
}

/**
 * @param {boolean} value
 */
function updateSyncEnabled(value) {
  store.dispatch('updateSyncEnabled', value)
}

/**
 * @param {boolean} value
 */
function updateSyncSubscriptions(value) {
  store.dispatch('updateSyncSubscriptions', value)
}

/**
 * @param {boolean} value
 */
function updateSyncWatchHistory(value) {
  store.dispatch('updateSyncWatchHistory', value)
}

/**
 * @param {string} value
 */
function updateSyncWebDavUrl(value) {
  store.dispatch('updateSyncWebDavUrl', value)
}

/**
 * @param {string} value
 */
function updateSyncWebDavPath(value) {
  store.dispatch('updateSyncWebDavPath', value)
}

/**
 * @param {boolean} value
 */
function updateSyncWebDavUseAuth(value) {
  store.dispatch('updateSyncWebDavUseAuth', value)
}

/**
 * @param {string} value
 */
function updateSyncWebDavUsername(value) {
  store.dispatch('updateSyncWebDavUsername', value)
}

/**
 * @param {string} value
 */
function updateSyncWebDavPassword(value) {
  store.dispatch('updateSyncWebDavPassword', value)
}

async function testSync() {

  const client = webdav.createClient(syncWebDavUrl.value, {
    username: syncWebDavUsername.value,
    password: syncWebDavPassword.value,
  });
  if (await client.exists('/') === true) {
    store.dispatch('updateSyncEnabled', true)
  } else {
    store.dispatch('updateSyncEnabled', false)
  }

}

</script>
