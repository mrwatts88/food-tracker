import axios from 'axios'
import type {
  CalorieEntry,
  ConfigValue,
  DailyGoalStreakStatus,
  EntryDivider,
  GoalConfigResponse,
  LabelParseResult,
  Lift,
  LiftUpdate,
  NutritionEntry,
  NutritionInsights,
  NutritionMetric,
  TDEEResponse,
  UnlockSchedule,
  UnlockScheduleSlot,
  UnlockStatus,
  VoiceParsePreview,
  WeightEntry,
} from '@/types'

const apiBaseUrl = import.meta.env.DEV ? import.meta.env.VITE_API_BASE_URL || '/api' : '/api'

const api = axios.create({
  baseURL: apiBaseUrl,
  headers: {
    'Content-Type': 'application/json',
  },
})

// Calorie API
export const calorieApi = {
  getEntries: () => api.get<CalorieEntry[]>('/calories'),
  getUnlockStatus: () => api.get<UnlockStatus>('/calories/unlock-status'),
  getUnlockSchedule: () => api.get<UnlockSchedule>('/calories/unlock-schedule'),
  saveUnlockSchedule: (slots: UnlockScheduleSlot[]) =>
    api.put<UnlockSchedule>('/calories/unlock-schedule', { slots }),
  resetUnlockSchedule: () => api.delete<UnlockSchedule>('/calories/unlock-schedule'),
  addEntry: (amount: number) => api.post<CalorieEntry>('/calories', { amount }),
  deleteEntry: (id: number) => api.delete(`/calories/${id}`),
}

export const entryDividerApi = {
  getEntries: () => api.get<EntryDivider[]>('/entry-dividers'),
  addDivider: () => api.post<EntryDivider>('/entry-dividers'),
}

const nutritionEndpoints: Record<NutritionMetric, string> = {
  protein: '/protein',
  sugar: '/sugar',
  caffeine: '/caffeine',
  carbs: '/carbs',
  sodium: '/sodium',
  fiber: '/fiber',
  steps: '/steps',
}

export const nutritionApi = {
  getEntries: (metric: NutritionMetric) => api.get<NutritionEntry[]>(nutritionEndpoints[metric]),
  getGoals: () => api.get<GoalConfigResponse>('/nutrition/goals'),
  getInsights: () => api.get<NutritionInsights>('/nutrition/insights'),
  addEntry: (metric: NutritionMetric, amount: number) =>
    api.post<NutritionEntry>(nutritionEndpoints[metric], { amount }),
  deleteEntry: (metric: NutritionMetric, id: number) =>
    api.delete(`${nutritionEndpoints[metric]}/${id}`),
}

export const dailyGoalApi = {
  getStreakStatus: () => api.get<DailyGoalStreakStatus>('/daily-goals/status'),
}

export const configApi = {
  getValues: () => api.get<ConfigValue[]>('/config'),
  updateValue: (metric: string, amount: number) =>
    api.put<ConfigValue>(`/config/${encodeURIComponent(metric)}`, { amount }),
}

export const voiceApi = {
  parseAudio: (formData: FormData) =>
    api.post<VoiceParsePreview>('/voice/parse', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    }),
}

export const labelApi = {
  parse: (image: Blob) => {
    const formData = new FormData()
    formData.set('image', image, 'label.jpg')

    return api.post<LabelParseResult>('/label/parse', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    })
  },
}

// Weight API
export const goalWeightApi = {
  get: () => api.get<{ goalWeight: number }>('/goal-weight'),
  save: (goalWeight: number) => api.put<{ goalWeight: number }>('/goal-weight', { goalWeight }),
}

export const hideWeightApi = {
  get: () => api.get<{ hideWeight: boolean }>('/hide-weight'),
  save: (hideWeight: boolean) => api.put<{ hideWeight: boolean }>('/hide-weight', { hideWeight }),
}

export const weightApi = {
  getEntries: () => api.get<WeightEntry[]>('/weight'),
  addEntry: (amount: number) => api.post<WeightEntry>('/weight', { amount }),
  deleteEntry: (date: string) => api.delete(`/weight/${date}`),
}

export const liftApi = {
  getLifts: () => api.get<Lift[]>('/lifts'),
  updateLift: (slug: string, input: LiftUpdate) =>
    api.patch<Lift>(`/lifts/${encodeURIComponent(slug)}`, input),
}

// TDEE API
export const tdeeApi = {
  getTDEE: () => api.get<TDEEResponse>('/tdee'),
}
