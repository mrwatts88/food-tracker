<script setup lang="ts">
import { onMounted } from 'vue'

import { useAppStore } from '@/stores/app'
import { useCalorieStore } from '@/stores/calorie'
import { useEntryDividerStore } from '@/stores/entryDivider'
import { useLiftStore } from '@/stores/lift'
import { useNutritionStore } from '@/stores/nutrition'
import { useWeightStore } from '@/stores/weight'
import ModeToggle from '@/components/ModeToggle.vue'
import CalorieMode from '@/components/CalorieMode.vue'
import EntryDrawer from '@/components/EntryDrawer.vue'
import LiftsMode from '@/components/LiftsMode.vue'
import PullToRefresh from '@/components/PullToRefresh.vue'
import StatsMode from '@/components/StatsMode.vue'

const appStore = useAppStore()
const calorieStore = useCalorieStore()
const entryDividerStore = useEntryDividerStore()
const liftStore = useLiftStore()
const nutritionStore = useNutritionStore()
const weightStore = useWeightStore()

async function refreshAll() {
  await Promise.all([
    calorieStore.refreshData(),
    entryDividerStore.fetchEntries(),
    liftStore.fetchLifts(),
    nutritionStore.refreshData(),
    weightStore.fetchEntries(),
    appStore.fetchHideWeight()
  ])
}

onMounted(async () => {
  await refreshAll()

  // Disabled: weight now syncs from Apple Health via an iOS Shortcut, often a day late,
  // so a missing weight for today no longer means it needs typing in.
  // if (!weightStore.todayWeight) {
  //   appStore.setMode('weight')
  //   appStore.setActiveMetric('weight')
  // }
})
</script>

<template>
  <ModeToggle />
  <PullToRefresh :on-refresh="refreshAll">
    <CalorieMode v-if="appStore.mode === 'calorie' || appStore.mode === 'weight'" />
    <LiftsMode v-if="appStore.mode === 'lifts'" />
    <StatsMode v-if="appStore.mode === 'stats'" />
  </PullToRefresh>
  <EntryDrawer />
</template>
