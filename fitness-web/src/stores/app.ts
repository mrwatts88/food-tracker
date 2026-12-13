import { ref } from 'vue'
import { defineStore } from 'pinia'
import { hideWeightApi } from '@/services/api'
import type { EntryMetric, Mode, TrackMetric } from '@/types'

const HIDE_WEIGHT_STORAGE_KEY = 'hideWeight'

export const useAppStore = defineStore('app', () => {
  const mode = ref<Mode>('calorie')
  const activeMetric = ref<EntryMetric>('calorie')
  const lastTrackMetric = ref<TrackMetric>('calorie')
  const drawerMetric = ref<EntryMetric | null>(null)
  const isDrawerOpen = ref(false)
  // Read from localStorage first so weight numbers never flash before the server answers.
  const hideWeight = ref(localStorage.getItem(HIDE_WEIGHT_STORAGE_KEY) === 'true')

  function applyHideWeight(value: boolean) {
    hideWeight.value = value
    localStorage.setItem(HIDE_WEIGHT_STORAGE_KEY, String(value))
  }

  async function fetchHideWeight() {
    try {
      const response = await hideWeightApi.get()
      applyHideWeight(response.data.hideWeight)
    } catch (error) {
      console.error('Failed to fetch hide weight setting:', error)
    }
  }

  async function setHideWeight(value: boolean) {
    const previous = hideWeight.value
    applyHideWeight(value)

    try {
      const response = await hideWeightApi.save(value)
      applyHideWeight(response.data.hideWeight)
    } catch (error) {
      applyHideWeight(previous)
      throw error
    }
  }

  function setMode(newMode: Mode) {
    mode.value = newMode
  }

  function setActiveMetric(newActiveMetric: EntryMetric) {
    activeMetric.value = newActiveMetric

    if (newActiveMetric !== 'weight') {
      lastTrackMetric.value = newActiveMetric
    }
  }

  function activateTrackMetric() {
    activeMetric.value = lastTrackMetric.value
  }

  function toggleDrawer() {
    isDrawerOpen.value = !isDrawerOpen.value

    if (isDrawerOpen.value) {
      drawerMetric.value = activeMetric.value
      return
    }

    drawerMetric.value = null
  }

  function closeDrawer() {
    isDrawerOpen.value = false
    drawerMetric.value = null
  }

  function openDrawer(metric: EntryMetric = activeMetric.value) {
    drawerMetric.value = metric
    isDrawerOpen.value = true
  }

  return {
    mode,
    activeMetric,
    lastTrackMetric,
    drawerMetric,
    isDrawerOpen,
    hideWeight,
    fetchHideWeight,
    setHideWeight,
    setMode,
    setActiveMetric,
    activateTrackMetric,
    toggleDrawer,
    closeDrawer,
    openDrawer
  }
})
