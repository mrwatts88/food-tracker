<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import UnlockScheduleEditor from '@/components/UnlockScheduleEditor.vue'
import { configApi, goalWeightApi } from '@/services/api'
import { useAppStore } from '@/stores/app'
import { useCalorieStore } from '@/stores/calorie'
import { useNutritionStore } from '@/stores/nutrition'
import type { ConfigValue } from '@/types'

type EditableConfigValue = ConfigValue & {
  draftAmount: string
  saving: boolean
}

const router = useRouter()
const appStore = useAppStore()
const savingHideWeight = ref(false)
const calorieStore = useCalorieStore()
const nutritionStore = useNutritionStore()
const loading = ref(true)
const error = ref<string | null>(null)
const values = ref<EditableConfigValue[]>([])
const goalWeight = ref<number | null>(null)
const goalWeightDraft = ref('')
const savingGoalWeight = ref(false)

const sortedValues = computed(() =>
  [...values.value].sort((left, right) => left.metric.localeCompare(right.metric)),
)

const labels: Record<string, string> = {
  calorie_deficit: 'Calorie deficit',
  calorie_target: 'Calorie target',
  caffeine: 'Caffeine target',
  carbs: 'Carbs limit',
  protein: 'Protein target',
  fiber: 'Fiber target',
  sodium: 'Sodium limit',
  steps: 'Steps target',
  sugar: 'Sugar limit',
}

async function fetchValues() {
  loading.value = true
  error.value = null

  try {
    const [response, goalWeightResponse] = await Promise.all([
      configApi.getValues(),
      goalWeightApi.get(),
    ])
    values.value = response.data.map((value) => ({
      ...value,
      draftAmount: String(value.amount),
      saving: false,
    }))
    goalWeight.value = goalWeightResponse.data.goalWeight
    goalWeightDraft.value = goalWeightResponse.data.goalWeight.toFixed(1)
  } catch (fetchError) {
    console.error('Failed to fetch config values:', fetchError)
    error.value = 'Settings could not be loaded.'
  } finally {
    loading.value = false
  }
}

async function saveValue(value: EditableConfigValue) {
  const draftAmount = String(value.draftAmount)
  const amount = Number(draftAmount)

  if (draftAmount.trim() === '' || !Number.isInteger(amount)) {
    error.value = 'Amount must be a whole number.'
    return
  }

  value.saving = true
  error.value = null

  try {
    const response = await configApi.updateValue(value.metric, amount)
    value.amount = response.data.amount
    value.draftAmount = String(response.data.amount)
    await Promise.all([
      calorieStore.refreshData({ setLoading: false }),
      nutritionStore.refreshData({ setLoading: false }),
    ])
  } catch (saveError) {
    console.error(`Failed to update ${value.metric}:`, saveError)
    error.value = `${value.metric} could not be saved.`
  } finally {
    value.saving = false
  }
}

const goalWeightUnchanged = computed(
  () => goalWeight.value !== null && Number(goalWeightDraft.value) === goalWeight.value,
)

async function saveGoalWeight() {
  const amount = Number(goalWeightDraft.value)

  if (String(goalWeightDraft.value).trim() === '' || !Number.isFinite(amount) || amount <= 0) {
    error.value = 'Goal weight must be a positive number.'
    return
  }

  savingGoalWeight.value = true
  error.value = null

  try {
    const response = await goalWeightApi.save(amount)
    goalWeight.value = response.data.goalWeight
    goalWeightDraft.value = response.data.goalWeight.toFixed(1)
    await calorieStore.refreshData({ setLoading: false })
  } catch (saveError) {
    console.error('Failed to update goal weight:', saveError)
    error.value = 'Goal weight could not be saved.'
  } finally {
    savingGoalWeight.value = false
  }
}

async function toggleHideWeight() {
  savingHideWeight.value = true
  error.value = null

  try {
    await appStore.setHideWeight(!appStore.hideWeight)
  } catch (saveError) {
    console.error('Failed to update hide weight:', saveError)
    error.value = 'Hide weight could not be saved.'
  } finally {
    savingHideWeight.value = false
  }
}

onMounted(() => {
  fetchValues()
  appStore.fetchHideWeight()
})
</script>

<template>
  <section class="settings-view">
    <header class="settings-header">
      <button
        class="icon-button"
        type="button"
        aria-label="Back"
        title="Back"
        @click="router.push('/')"
      >
        <span aria-hidden="true">‹</span>
      </button>
      <h1>Settings</h1>
    </header>

    <p v-if="error" class="settings-message settings-message--error">{{ error }}</p>

    <div v-if="loading" class="settings-loading">Loading settings...</div>
    <form v-else class="settings-list" @submit.prevent>
      <div class="settings-row settings-row--toggle">
        <label for="config-hide-weight">
          Hide weight
          <small>Hides weight numbers everywhere. Weigh-ins still count toward your targets.</small>
        </label>
        <button
          id="config-hide-weight"
          class="settings-toggle"
          :class="{ 'settings-toggle--on': appStore.hideWeight }"
          type="button"
          role="switch"
          :aria-checked="appStore.hideWeight"
          :disabled="savingHideWeight"
          @click="toggleHideWeight"
        >
          <span class="settings-toggle-knob"></span>
        </button>
      </div>
      <div class="settings-row">
        <label for="config-goal-weight">
          Goal weight
          <small>lb</small>
        </label>
        <input
          id="config-goal-weight"
          v-model="goalWeightDraft"
          type="number"
          inputmode="decimal"
          step="0.1"
        />
        <button
          class="settings-save"
          type="button"
          :disabled="savingGoalWeight || goalWeightUnchanged"
          @click="saveGoalWeight"
        >
          {{ savingGoalWeight ? 'Saving' : 'Save' }}
        </button>
      </div>
      <div v-for="value in sortedValues" :key="value.metric" class="settings-row">
        <label :for="`config-${value.metric}`">
          {{ labels[value.metric] ?? value.metric }}
          <small v-if="value.metric === 'calorie_target'">0 uses the weight-derived target</small>
        </label>
        <input
          :id="`config-${value.metric}`"
          v-model="value.draftAmount"
          type="number"
          inputmode="numeric"
        />
        <button
          class="settings-save"
          type="button"
          :disabled="value.saving || value.draftAmount === String(value.amount)"
          @click="saveValue(value)"
        >
          {{ value.saving ? 'Saving' : 'Save' }}
        </button>
      </div>
    </form>

    <UnlockScheduleEditor />
  </section>
</template>

<style scoped>
.settings-view {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: auto;
  padding: var(--spacing-md);
  padding-top: calc(var(--spacing-md) + env(safe-area-inset-top, 0px));
  background: var(--color-background);
}

@media (min-width: 429px) {
  .settings-view {
    border-top: 3px solid var(--color-surface);
    border-left: 3px solid var(--color-surface);
    border-right: 3px solid var(--color-surface);
    border-bottom: 3px solid var(--color-surface);
    border-top-left-radius: var(--border-radius);
    border-top-right-radius: var(--border-radius);
    border-bottom-left-radius: var(--border-radius);
    border-bottom-right-radius: var(--border-radius);
  }
}

.settings-header {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
  margin-bottom: var(--spacing-md);
}

.settings-header h1 {
  font-size: 22px;
  line-height: 1.1;
}

.icon-button {
  width: 40px;
  height: 40px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  color: var(--color-text);
  font-size: 28px;
  line-height: 1;
  cursor: pointer;
}

.settings-message,
.settings-loading {
  margin-bottom: var(--spacing-md);
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(16, 185, 129, 0.12);
  color: #a7f3d0;
  font-size: 13px;
}

.settings-message--error {
  background: rgba(248, 113, 113, 0.14);
  color: #fecaca;
}

.settings-list {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-sm);
}

.settings-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 96px 72px;
  align-items: center;
  gap: var(--spacing-sm);
  padding: 10px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
}

.settings-row label {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--color-text-secondary);
  font-size: 13px;
  font-weight: 700;
}

.settings-row label small {
  display: block;
  margin-top: 3px;
  color: var(--color-text-muted);
  font-size: 11px;
  font-weight: 500;
}

.settings-row input {
  min-width: 0;
  height: 38px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  padding: 0 10px;
}

.settings-save {
  height: 38px;
  border: 1px solid rgba(16, 185, 129, 0.35);
  border-radius: 8px;
  background: rgba(16, 185, 129, 0.12);
  color: #86efac;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
}

.settings-row--toggle {
  grid-template-columns: minmax(0, 1fr) auto;
}

.settings-toggle {
  position: relative;
  width: 52px;
  height: 32px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  background: var(--color-surface);
  cursor: pointer;
  transition: background 0.2s ease;
}

.settings-toggle--on {
  border-color: rgba(16, 185, 129, 0.5);
  background: rgba(16, 185, 129, 0.45);
}

.settings-toggle-knob {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--color-text);
  transition: transform 0.2s ease;
}

.settings-toggle--on .settings-toggle-knob {
  transform: translateX(20px);
}

.settings-toggle:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.settings-save:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
</style>
