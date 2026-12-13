import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import type Anthropic from '@anthropic-ai/sdk'
import type OpenAI from 'openai'

import { createApp } from './app'
import type { AppConfig } from './config'
import { readMigrationFiles } from './db/run-migrations'
import {
  appSettings,
  caffeineEntries,
  calorieEntries,
  carbsEntries,
  dailyGoalDays,
  dailyGoalStreakState,
  entryDividers,
  lifts,
  nutritionGoals,
  proteinEntries,
  sodiumEntries,
  fiberEntries,
  stepsEntries,
  schema,
  sugarEntries,
  weightEntries
} from './db/schema'
import type { AlertEmail, AlertNotifier } from './lib/alerts'
import { createLabelParser, type LabelParser } from './lib/label'
import { createVoiceParser, type VoiceParser } from './lib/voice'

const now = new Date('2026-03-17T17:00:00.000Z')
const timezone = 'America/Chicago'
const defaultUnlockSchedule = '09:00=0.25,12:00=0.25,17:00=0.25,21:00=0.25'

const client = new PGlite()
const db = drizzle(client, { schema })
const defaultConfig: AppConfig = {
  appTimezone: timezone,
  calorieUnlockSchedule: defaultUnlockSchedule,
  calorieUnlockFallbackGoal: 2000,
  goalWeight: 189,
  openAiApiKey: 'test-openai-key',
  openAiTranscribeModel: 'gpt-4o-mini-transcribe',
  openAiParseModel: 'gpt-5.4-mini',
  anthropicLabelModel: 'claude-opus-5-5',
  port: 3000
}
const app = createTestApp()

beforeAll(async () => {
  const migrations = await readMigrationFiles()

  for (const migration of migrations) {
    await client.exec(migration.sql)
  }
})

afterAll(async () => {
  await client.close()
})

function createTestApp(
  options: {
    now?: Date
    config?: Partial<AppConfig>
    notifier?: AlertNotifier | null
    voiceParser?: VoiceParser | null
    labelParser?: LabelParser | null
  } = {}
) {
  return createApp({
    db,
    now: () => options.now ?? now,
    config: {
      ...defaultConfig,
      ...options.config
    },
    notifier: options.notifier,
    voiceParser: options.voiceParser,
    labelParser: options.labelParser
  })
}

function createNotifierSpy(options: { fail?: boolean } = {}) {
  const sent: AlertEmail[] = []

  return {
    sent,
    notifier: {
      async send(message) {
        sent.push(message)

        if (options.fail) {
          throw new Error('SMTP unavailable')
        }
      }
    } satisfies AlertNotifier
  }
}

function createAudioFormData(contents = 'audio-bytes') {
  const formData = new FormData()
  formData.set('audio', new File([contents], 'voice.webm', { type: 'audio/webm' }))
  return formData
}

function createOpenAiVoiceParserMock(options: {
  transcript: string
  parsed:
    | {
        items: Array<{
          kind: 'explicit_metric' | 'food_item'
          rawText: string
          name?: string
          quantityText?: string | null
          estimated: Array<{
            metric: 'calorie' | 'protein' | 'sugar' | 'caffeine' | 'carbs' | 'sodium' | 'fiber'
            amount: number
          }>
        }>
        warnings?: string[]
      }
    | null
}) {
  const openai = {
    audio: {
      transcriptions: {
        create: vi.fn(async () => options.transcript)
      }
    },
    responses: {
      parse: vi.fn(async () => ({
        output_parsed:
          options.parsed === null
            ? null
            : {
                items: options.parsed.items,
                warnings: options.parsed.warnings ?? []
              }
      }))
    }
  } as unknown as Pick<OpenAI, 'audio' | 'responses'>

  const parser = createVoiceParser(defaultConfig, { openai })

  if (parser === null) {
    throw new Error('Expected voice parser to be created in tests')
  }

  return {
    parser,
    openai
  }
}

async function clearTrackingData() {
  await db.delete(calorieEntries)
  await db.delete(proteinEntries)
  await db.delete(sugarEntries)
  await db.delete(caffeineEntries)
  await db.delete(carbsEntries)
  await db.delete(sodiumEntries)
  await db.delete(fiberEntries)
  await db.delete(stepsEntries)
  await db.delete(entryDividers)
  await db.delete(dailyGoalDays)
  await db.delete(dailyGoalStreakState)
  await db.delete(weightEntries)
}

async function addEntryAt(
  path: 'calories' | 'protein' | 'sugar' | 'caffeine' | 'carbs' | 'sodium' | 'fiber' | 'steps',
  createdAt: Date,
  amount: number
) {
  const entryApp = createTestApp({ now: createdAt })
  const response = await entryApp.request(`/api/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount })
  })

  expect(response.status).toBe(201)
}

async function addSuccessfulDailyGoalEntries(createdAt: Date) {
  await addEntryAt('calories', createdAt, 1500)
  await addEntryAt('protein', createdAt, 120)
  await addEntryAt('sugar', createdAt, 50)
  await addEntryAt('caffeine', createdAt, 100)
  await addEntryAt('carbs', createdAt, 150)
  await addEntryAt('steps', createdAt, 8000)
}

// 90 days at 2500 cal/day while losing 1 lb/week, so the true TDEE is 3000.
async function seedTdeeFixture() {
  await clearTrackingData()

  for (let index = 0; index < 90; index += 1) {
    const createdAt = new Date(now)
    createdAt.setUTCDate(createdAt.getUTCDate() - index - 1)

    await db.insert(calorieEntries).values({
      amount: 2500,
      createdAt
    })

    const weighedAt = new Date(now)
    weighedAt.setUTCDate(weighedAt.getUTCDate() - index)

    await db.insert(weightEntries).values({
      createdAt: weighedAt.toISOString().slice(0, 10),
      amount: 198 + index / 7
    })
  }
}

describe('fitness api', () => {
  it('returns health status', async () => {
    const response = await app.request('/api/health')

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'healthy' })
  })

  it('parses explicit metric speech without inferring calories', async () => {
    const { parser, openai } = createOpenAiVoiceParserMock({
      transcript: 'add 4 grams protein, 20 grams sugar, and 100 mg caffeine',
      parsed: {
        items: [
          {
            kind: 'explicit_metric',
            rawText: '4 grams protein',
            estimated: [{ metric: 'protein', amount: 4 }]
          },
          {
            kind: 'explicit_metric',
            rawText: '20 grams sugar',
            estimated: [{ metric: 'sugar', amount: 20 }]
          },
          {
            kind: 'explicit_metric',
            rawText: '100 mg caffeine',
            estimated: [{ metric: 'caffeine', amount: 100 }]
          }
        ]
      }
    })
    const voiceApp = createTestApp({ voiceParser: parser })

    const response = await voiceApp.request('/api/voice/parse', {
      method: 'POST',
      body: createAudioFormData()
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      transcript: 'add 4 grams protein, 20 grams sugar, and 100 mg caffeine',
      items: [
        {
          kind: 'explicit_metric',
          rawText: '4 grams protein',
          quantityText: null,
          estimated: [{ metric: 'protein', amount: 4 }]
        },
        {
          kind: 'explicit_metric',
          rawText: '20 grams sugar',
          quantityText: null,
          estimated: [{ metric: 'sugar', amount: 20 }]
        },
        {
          kind: 'explicit_metric',
          rawText: '100 mg caffeine',
          quantityText: null,
          estimated: [{ metric: 'caffeine', amount: 100 }]
        }
      ],
      totals: {
        calorie: 0,
        protein: 4,
        sugar: 20,
        caffeine: 100,
        carbs: 0,
        sodium: 0,
        fiber: 0
      },
      warnings: []
    })
    expect(openai.audio.transcriptions.create).toHaveBeenCalledWith({
      file: expect.any(File),
      model: 'gpt-4o-mini-transcribe',
      response_format: 'text'
    })
    expect(openai.responses.parse).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-5.4-mini'
      })
    )
  })

  it('parses explicit calories alongside other direct metrics', async () => {
    const { parser } = createOpenAiVoiceParserMock({
      transcript: 'add 300 calories and 10 grams protein',
      parsed: {
        items: [
          {
            kind: 'explicit_metric',
            rawText: '300 calories',
            estimated: [{ metric: 'calorie', amount: 300 }]
          },
          {
            kind: 'explicit_metric',
            rawText: '10 grams protein',
            estimated: [{ metric: 'protein', amount: 10 }]
          }
        ]
      }
    })
    const voiceApp = createTestApp({ voiceParser: parser })

    const response = await voiceApp.request('/api/voice/parse', {
      method: 'POST',
      body: createAudioFormData()
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      totals: {
        calorie: 300,
        protein: 10,
        sugar: 0,
        caffeine: 0,
        carbs: 0,
        sodium: 0,
        fiber: 0
      }
    })
  })

  it('does not infer calories from macro-only speech', async () => {
    const { parser } = createOpenAiVoiceParserMock({
      transcript: 'add 10 grams protein',
      parsed: {
        items: [
          {
            kind: 'explicit_metric',
            rawText: '10 grams protein',
            estimated: [
              { metric: 'protein', amount: 10 },
              { metric: 'calorie', amount: 0 }
            ]
          }
        ]
      }
    })
    const voiceApp = createTestApp({ voiceParser: parser })

    const response = await voiceApp.request('/api/voice/parse', {
      method: 'POST',
      body: createAudioFormData()
    })
    const body = (await response.json()) as {
      totals: Record<'calorie' | 'protein' | 'sugar' | 'caffeine' | 'carbs' | 'sodium' | 'fiber', number>
      items: Array<{
        estimated: Array<{ metric: string; amount: number }>
      }>
    }

    expect(response.status).toBe(200)
    expect(body.totals).toEqual({
      calorie: 0,
      protein: 10,
      sugar: 0,
      caffeine: 0,
      carbs: 0,
      sodium: 0,
      fiber: 0
    })
    expect(body.items[0]?.estimated).toEqual([{ metric: 'protein', amount: 10 }])
  })

  it('returns estimated totals for food item speech', async () => {
    const { parser } = createOpenAiVoiceParserMock({
      transcript: 'add one banana',
      parsed: {
        items: [
          {
            kind: 'food_item',
            rawText: 'one banana',
            name: 'banana',
            quantityText: 'one',
            estimated: [
              { metric: 'calorie', amount: 105 },
              { metric: 'protein', amount: 1 },
              { metric: 'sugar', amount: 14 }
            ]
          }
        ]
      }
    })
    const voiceApp = createTestApp({ voiceParser: parser })

    const response = await voiceApp.request('/api/voice/parse', {
      method: 'POST',
      body: createAudioFormData()
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      transcript: 'add one banana',
      totals: {
        calorie: 105,
        protein: 1,
        sugar: 14,
        caffeine: 0,
        carbs: 0,
        sodium: 0,
        fiber: 0
      },
      items: [
        {
          kind: 'food_item',
          name: 'banana',
          quantityText: 'one'
        }
      ]
    })
  })

  it('combines food-derived estimates with explicit metrics', async () => {
    const { parser } = createOpenAiVoiceParserMock({
      transcript: 'add a protein bar and 100 mg caffeine',
      parsed: {
        items: [
          {
            kind: 'food_item',
            rawText: 'a protein bar',
            name: 'protein bar',
            quantityText: 'a',
            estimated: [
              { metric: 'calorie', amount: 200 },
              { metric: 'protein', amount: 20 },
              { metric: 'sugar', amount: 8 }
            ]
          },
          {
            kind: 'explicit_metric',
            rawText: '100 mg caffeine',
            estimated: [{ metric: 'caffeine', amount: 100 }]
          }
        ]
      }
    })
    const voiceApp = createTestApp({ voiceParser: parser })

    const response = await voiceApp.request('/api/voice/parse', {
      method: 'POST',
      body: createAudioFormData()
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      totals: {
        calorie: 200,
        protein: 20,
        sugar: 8,
        caffeine: 100,
        carbs: 0,
        sodium: 0,
        fiber: 0
      }
    })
  })

  it('parses typed text without transcribing audio', async () => {
    const { parser, openai } = createOpenAiVoiceParserMock({
      transcript: 'unused',
      parsed: {
        items: [
          {
            kind: 'food_item',
            rawText: 'a bagel',
            name: 'bagel',
            quantityText: '1',
            estimated: [
              { metric: 'calorie', amount: 280 },
              { metric: 'protein', amount: 10 }
            ]
          }
        ]
      }
    })
    const textApp = createTestApp({ voiceParser: parser })

    const response = await textApp.request('/api/text/parse', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'a bagel' })
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      transcript: 'a bagel',
      totals: {
        calorie: 280,
        protein: 10,
        sugar: 0,
        caffeine: 0,
        carbs: 0,
        sodium: 0,
        fiber: 0
      }
    })
    expect(openai.audio.transcriptions.create).not.toHaveBeenCalled()
  })

  it('rejects text parse requests without usable text', async () => {
    const { parser } = createOpenAiVoiceParserMock({
      transcript: 'unused',
      parsed: { items: [] }
    })
    const textApp = createTestApp({ voiceParser: parser })

    const response = await textApp.request('/api/text/parse', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '   ' })
    })

    expect(response.status).toBe(400)
  })

  it('returns warnings for empty or unsupported transcripts', async () => {
    const emptyMock = createOpenAiVoiceParserMock({
      transcript: '   ',
      parsed: {
        items: [],
        warnings: []
      }
    })
    const emptyApp = createTestApp({ voiceParser: emptyMock.parser })

    const emptyResponse = await emptyApp.request('/api/voice/parse', {
      method: 'POST',
      body: createAudioFormData()
    })

    expect(emptyResponse.status).toBe(200)
    await expect(emptyResponse.json()).resolves.toEqual({
      transcript: '',
      items: [],
      totals: {
        calorie: 0,
        protein: 0,
        sugar: 0,
        caffeine: 0,
        carbs: 0,
        sodium: 0,
        fiber: 0
      },
      warnings: ['No speech was detected.']
    })
    expect(emptyMock.openai.responses.parse).not.toHaveBeenCalled()

    const unsupportedMock = createOpenAiVoiceParserMock({
      transcript: 'log my vibes',
      parsed: {
        items: [],
        warnings: ['No nutrition entries were detected from the request.']
      }
    })
    const unsupportedApp = createTestApp({ voiceParser: unsupportedMock.parser })

    const unsupportedResponse = await unsupportedApp.request('/api/voice/parse', {
      method: 'POST',
      body: createAudioFormData()
    })

    expect(unsupportedResponse.status).toBe(200)
    await expect(unsupportedResponse.json()).resolves.toMatchObject({
      transcript: 'log my vibes',
      items: [],
      totals: {
        calorie: 0,
        protein: 0,
        sugar: 0,
        caffeine: 0,
        carbs: 0,
        sodium: 0,
        fiber: 0
      },
      warnings: ['No nutrition entries were detected from the request.']
    })
  })

  it('rejects malformed voice parse uploads', async () => {
    const response = await app.request('/api/voice/parse', {
      method: 'POST',
      body: 'not multipart'
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Invalid multipart form data'
    })
  })

  describe('label parse', () => {
    function createLabelParserMock(parsedOutput: unknown, stopReason = 'end_turn') {
      const parse = vi.fn(async () => ({ stop_reason: stopReason, parsed_output: parsedOutput }))
      const anthropic = { beta: { messages: { parse } } } as unknown as Pick<Anthropic, 'beta'>
      const parser = createLabelParser(defaultConfig, { anthropic })

      if (parser === null) {
        throw new Error('Expected label parser to be created in tests')
      }

      return { parser, parse }
    }

    function createImageFormData(type = 'image/jpeg') {
      const formData = new FormData()
      formData.set('image', new File(['image-bytes'], 'label.jpg', { type }))
      return formData
    }

    const blankPerServing = {
      calorie: null,
      protein: null,
      sugar: null,
      carbs: null,
      sodium: null,
      fiber: null
    }

    it('returns per-serving values and converts the serving mass to grams', async () => {
      const { parser, parse } = createLabelParserMock({
        isNutritionLabel: true,
        productName: 'Trail Mix',
        servingSizeText: '1/4 cup (1 oz)',
        servingMass: { amount: 1, unit: 'oz' },
        perServing: { ...blankPerServing, calorie: 160, carbs: 14, sugar: 8, sodium: 75, protein: 4.5, fiber: 3 },
        warnings: []
      })
      const labelApp = createTestApp({ labelParser: parser })

      const response = await labelApp.request('/api/label/parse', {
        method: 'POST',
        body: createImageFormData()
      })

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({
        productName: 'Trail Mix',
        servingSizeText: '1/4 cup (1 oz)',
        servingGrams: 28.3,
        perServing: { ...blankPerServing, calorie: 160, carbs: 14, sugar: 8, sodium: 75, protein: 4.5, fiber: 3 },
        warnings: []
      })
      expect(parse).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'claude-opus-5-5',
          messages: [
            expect.objectContaining({
              content: expect.arrayContaining([
                expect.objectContaining({
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: 'image/jpeg',
                    data: Buffer.from('image-bytes').toString('base64')
                  }
                })
              ])
            })
          ]
        })
      )
    })

    it('returns null servingGrams when the serving is only a volume', async () => {
      const { parser } = createLabelParserMock({
        isNutritionLabel: true,
        productName: null,
        servingSizeText: '1 cup (240mL)',
        servingMass: null,
        perServing: { ...blankPerServing, calorie: 120 },
        warnings: []
      })
      const labelApp = createTestApp({ labelParser: parser })

      const response = await labelApp.request('/api/label/parse', {
        method: 'POST',
        body: createImageFormData()
      })

      const body = await response.json()
      expect(body.servingGrams).toBeNull()
      expect(body.perServing.calorie).toBe(120)
    })

    it('warns when the photo is not a nutrition label or was refused', async () => {
      const notLabel = createLabelParserMock({
        isNutritionLabel: false,
        productName: null,
        servingSizeText: null,
        servingMass: null,
        perServing: blankPerServing,
        warnings: []
      })
      const notLabelResponse = await createTestApp({ labelParser: notLabel.parser }).request(
        '/api/label/parse',
        { method: 'POST', body: createImageFormData() }
      )
      expect((await notLabelResponse.json()).warnings).toEqual([
        'That does not look like a nutrition facts label.'
      ])

      const refused = createLabelParserMock(null, 'refusal')
      const refusedResponse = await createTestApp({ labelParser: refused.parser }).request(
        '/api/label/parse',
        { method: 'POST', body: createImageFormData() }
      )
      expect((await refusedResponse.json()).warnings).toEqual([
        'The label could not be read. Try another photo.'
      ])
    })

    it('rejects missing images, unsupported types, and unconfigured parsers', async () => {
      const { parser } = createLabelParserMock(null)
      const labelApp = createTestApp({ labelParser: parser })

      const missing = await labelApp.request('/api/label/parse', {
        method: 'POST',
        body: new FormData()
      })
      expect(missing.status).toBe(400)

      const heic = await labelApp.request('/api/label/parse', {
        method: 'POST',
        body: createImageFormData('image/heic')
      })
      expect(heic.status).toBe(400)

      const unconfigured = await createTestApp({ labelParser: null }).request('/api/label/parse', {
        method: 'POST',
        body: createImageFormData()
      })
      expect(unconfigured.status).toBe(503)
    })
  })

  it('returns the default nutrition goals', async () => {
    const response = await app.request('/api/nutrition/goals')

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      protein: 100,
      sugar: 80,
      caffeine: 280,
      carbs: 200,
      sodium: 2300,
      fiber: 30,
      steps: 7000,
      calorieDeficit: 250,
      calorieTarget: null
    })
  })

  it('returns updated nutrition goals from the config table', async () => {
    await db
      .insert(nutritionGoals)
      .values({ metric: 'protein', amount: 120 })
      .onConflictDoUpdate({
        target: nutritionGoals.metric,
        set: { amount: 120 }
      })

    const response = await app.request('/api/nutrition/goals')

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      protein: 120,
      sugar: 80,
      caffeine: 280,
      carbs: 200,
      sodium: 2300,
      fiber: 30,
      steps: 7000,
      calorieDeficit: 250,
      calorieTarget: null
    })

    await db
      .insert(nutritionGoals)
      .values({ metric: 'protein', amount: 100 })
      .onConflictDoUpdate({
        target: nutritionGoals.metric,
        set: { amount: 100 }
      })
  })

  it('returns nutrition insights from the prior seven logged days', async () => {
    await clearTrackingData()
    // Two logged days before today (Chicago): Mar 15 and Mar 16. Mar 14 has
    // protein but no calories, so it does not count as a logged day.
    await addEntryAt('calories', new Date('2026-03-16T17:00:00.000Z'), 1800)
    await addEntryAt('protein', new Date('2026-03-16T17:00:00.000Z'), 80)
    await addEntryAt('sodium', new Date('2026-03-16T17:00:00.000Z'), 3000)
    await addEntryAt('calories', new Date('2026-03-15T17:00:00.000Z'), 1800)
    await addEntryAt('protein', new Date('2026-03-15T17:00:00.000Z'), 60)
    await addEntryAt('sodium', new Date('2026-03-15T17:00:00.000Z'), 2000)
    await addEntryAt('protein', new Date('2026-03-14T17:00:00.000Z'), 500)
    // Today and older than the window are both ignored.
    await addEntryAt('calories', new Date('2026-03-17T15:00:00.000Z'), 500)
    await addEntryAt('protein', new Date('2026-03-17T15:00:00.000Z'), 999)
    await addEntryAt('calories', new Date('2026-03-09T17:00:00.000Z'), 1800)
    await addEntryAt('protein', new Date('2026-03-09T17:00:00.000Z'), 999)

    const response = await app.request('/api/nutrition/insights')
    const body = (await response.json()) as {
      windowDays: number
      daysLogged: number
      metrics: Array<{ metric: string; average: number | null; todayTarget: number | null; status: string }>
    }

    expect(response.status).toBe(200)
    expect(body.windowDays).toBe(7)
    expect(body.daysLogged).toBe(2)
    expect(body.metrics.map(metric => metric.metric)).toEqual([
      'sodium',
      'carbs',
      'fiber',
      'sugar',
      'protein',
      'caffeine'
    ])
    expect(body.metrics.find(metric => metric.metric === 'protein')).toMatchObject({
      average: 70,
      todayTarget: 160,
      status: 'more'
    })
    expect(body.metrics.find(metric => metric.metric === 'sodium')).toMatchObject({
      average: 2500,
      todayTarget: 1900,
      status: 'less'
    })
    expect(body.metrics.find(metric => metric.metric === 'carbs')).toMatchObject({
      average: 0,
      todayTarget: 200,
      status: 'on-track'
    })

    await clearTrackingData()
  })

  it('returns editable config values with defaults', async () => {
    await db.delete(nutritionGoals)
    await db.insert(nutritionGoals).values({ metric: 'protein', amount: 130 })

    const response = await app.request('/api/config')

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual([
      { metric: 'caffeine', amount: 280 },
      { metric: 'calorie_deficit', amount: 250 },
      { metric: 'calorie_target', amount: 0 },
      { metric: 'carbs', amount: 200 },
      { metric: 'fiber', amount: 30 },
      { metric: 'protein', amount: 130 },
      { metric: 'sodium', amount: 2300 },
      { metric: 'steps', amount: 7000 },
      { metric: 'sugar', amount: 80 }
    ])

    await db.delete(nutritionGoals)
  })

  it('updates a config value', async () => {
    const response = await app.request('/api/config/calorie_deficit', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ amount: 325 })
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      metric: 'calorie_deficit',
      amount: 325
    })

    const goalsResponse = await app.request('/api/nutrition/goals')
    await expect(goalsResponse.json()).resolves.toMatchObject({
      calorieDeficit: 325
    })

    await db.delete(nutritionGoals)
  })

  it('falls back to default goals when the nutrition goals table has not been migrated yet', async () => {
    const legacyClient = new PGlite()
    const legacyDb = drizzle(legacyClient, { schema })

    try {
      const migrations = await readMigrationFiles()

      for (const migration of migrations.filter(migration => migration.id !== '0004_nutrition_goals')) {
        await legacyClient.exec(migration.sql)
      }

      const legacyApp = createApp({
        db: legacyDb,
        now: () => now,
        config: defaultConfig
      })

      const goalsResponse = await legacyApp.request('/api/nutrition/goals')
      expect(goalsResponse.status).toBe(200)
      await expect(goalsResponse.json()).resolves.toEqual({
        protein: 100,
        sugar: 80,
        caffeine: 280,
        carbs: 200,
        sodium: 2300,
        fiber: 30,
        steps: 7000,
        calorieDeficit: 250,
        calorieTarget: null
      })

      const unlockResponse = await legacyApp.request('/api/calories/unlock-status')
      const unlockBody = (await unlockResponse.json()) as {
        dailyTargetCalories: number
      }

      expect(unlockResponse.status).toBe(200)
      expect(unlockBody).toMatchObject({
        dailyTargetCalories: 2000
      })
    } finally {
      await legacyClient.close()
    }
  })

  it('creates, lists, and deletes calorie entries for the current local day', async () => {
    await db.insert(calorieEntries).values({
      amount: 100,
      createdAt: new Date('2026-03-17T04:59:59.000Z')
    })

    const createResponse = await app.request('/api/calories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 350 })
    })

    expect(createResponse.status).toBe(201)

    const listResponse = await app.request('/api/calories')
    const entries = (await listResponse.json()) as Array<{
      id: number
      amount: number
      createdAt: string
    }>

    expect(listResponse.status).toBe(200)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      amount: 350,
      createdAt: '2026-03-17 12:00:00'
    })

    const deleteResponse = await app.request(`/api/calories/${entries[0].id}`, {
      method: 'DELETE'
    })

    expect(deleteResponse.status).toBe(200)
  })

  it('creates and lists shared entry dividers for the current local day in descending order', async () => {
    await clearTrackingData()
    await db.insert(entryDividers).values([
      {
        createdAt: new Date('2026-03-17T04:59:59.000Z')
      },
      {
        createdAt: new Date('2026-03-17T16:30:00.000Z')
      }
    ])

    const dividerApp = createTestApp({
      now: new Date('2026-03-17T20:15:00.000Z')
    })

    const createResponse = await dividerApp.request('/api/entry-dividers', {
      method: 'POST'
    })

    expect(createResponse.status).toBe(201)
    await expect(createResponse.json()).resolves.toMatchObject({
      createdAt: '2026-03-17 15:15:00'
    })

    const listResponse = await dividerApp.request('/api/entry-dividers')
    const dividers = (await listResponse.json()) as Array<{
      id: number
      createdAt: string
    }>

    expect(listResponse.status).toBe(200)
    expect(dividers).toHaveLength(2)
    expect(dividers.map(divider => divider.createdAt)).toEqual([
      '2026-03-17 15:15:00',
      '2026-03-17 11:30:00'
    ])
  })

  it('does not change calorie unlock status when inserting a divider', async () => {
    await clearTrackingData()
    await db.insert(calorieEntries).values({
      amount: 300,
      createdAt: new Date('2026-03-17T15:15:00.000Z')
    })

    const dividerApp = createTestApp({
      now: new Date('2026-03-17T17:30:00.000Z')
    })

    const beforeResponse = await dividerApp.request('/api/calories/unlock-status')
    const beforeBody = (await beforeResponse.json()) as {
      consumedCalories: number
      unlockedCalories: number
      availableCalories: number
      overdrawCalories: number
      nextScheduledUnlockCalories: number
      nextEffectiveUnlockCalories: number
      noBorrowUnlockStreak: number
    }

    expect(beforeResponse.status).toBe(200)

    const createResponse = await dividerApp.request('/api/entry-dividers', {
      method: 'POST'
    })

    expect(createResponse.status).toBe(201)

    const afterResponse = await dividerApp.request('/api/calories/unlock-status')
    const afterBody = (await afterResponse.json()) as typeof beforeBody

    expect(afterResponse.status).toBe(200)
    expect(afterBody).toMatchObject(beforeBody)
  })

  it('creates and lists seeded lifts in display order', async () => {
    const response = await app.request('/api/lifts')
    const body = (await response.json()) as Array<{
      slug: string
      name: string
      description: string
      set1Weight: number
      set2Weight: number
      set3Weight: number
      sortOrder: number
    }>

    expect(response.status).toBe(200)
    expect(body).toHaveLength(9)
    expect(body.map(lift => lift.slug)).toEqual([
      'triceps-extension',
      'bicep-curl',
      'delt-raise',
      'shoulder-press',
      'chest-press',
      'lat-pull-down',
      'seated-leg-curl',
      'leg-extension',
      'seated-leg-press'
    ])
    expect(body[0]).toMatchObject({
      name: 'Triceps extension',
      description: '3 sets / 12 reps / 1 minute rest / move up if complete',
      set1Weight: 30,
      set2Weight: 30,
      set3Weight: 30,
      sortOrder: 1
    })
  })

  it('updates one lift without changing other lifts', async () => {
    const updateResponse = await app.request('/api/lifts/bicep-curl', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        set1Weight: 30,
        set2Weight: 25,
        set3Weight: 20
      })
    })
    const updated = (await updateResponse.json()) as {
      slug: string
      set1Weight: number
      set2Weight: number
      set3Weight: number
    }

    expect(updateResponse.status).toBe(200)
    expect(updated).toMatchObject({
      slug: 'bicep-curl',
      set1Weight: 30,
      set2Weight: 25,
      set3Weight: 20
    })

    const listResponse = await app.request('/api/lifts')
    const lifts = (await listResponse.json()) as Array<{
      slug: string
      set1Weight: number
      set2Weight: number
      set3Weight: number
    }>

    expect(lifts.find(lift => lift.slug === 'bicep-curl')).toMatchObject({
      set1Weight: 30,
      set2Weight: 25,
      set3Weight: 20
    })
    expect(lifts.find(lift => lift.slug === 'triceps-extension')).toMatchObject({
      set1Weight: 30,
      set2Weight: 30,
      set3Weight: 30
    })
  })

  it('rejects invalid lift weights', async () => {
    const negativeResponse = await app.request('/api/lifts/chest-press', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        set1Weight: -5,
        set2Weight: 60,
        set3Weight: 60
      })
    })

    expect(negativeResponse.status).toBe(400)

    const decimalResponse = await app.request('/api/lifts/chest-press', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        set1Weight: 60,
        set2Weight: 62.5,
        set3Weight: 60
      })
    })

    expect(decimalResponse.status).toBe(400)
  })

  it('returns 404 when updating an unknown lift', async () => {
    const response = await app.request('/api/lifts/unknown-lift', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        set1Weight: 10,
        set2Weight: 10,
        set3Weight: 10
      })
    })

    expect(response.status).toBe(404)
  })

  it('auto-inserts a divider when the latest tracked item across metrics is more than 10 minutes earlier', async () => {
    await clearTrackingData()
    await db.insert(proteinEntries).values({
      amount: 35,
      createdAt: new Date('2026-03-17T15:00:00.000Z')
    })

    const calorieApp = createTestApp({
      now: new Date('2026-03-17T15:15:01.000Z')
    })

    const createResponse = await calorieApp.request('/api/calories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 220 })
    })

    expect(createResponse.status).toBe(201)

    const dividerResponse = await calorieApp.request('/api/entry-dividers')
    const dividers = (await dividerResponse.json()) as Array<{
      id: number
      createdAt: string
    }>

    expect(dividerResponse.status).toBe(200)
    expect(dividers).toHaveLength(1)
    expect(dividers[0]).toMatchObject({
      createdAt: '2026-03-17 10:15:01'
    })
  })

  it('does not auto-insert a divider when the latest tracked item is within 10 minutes', async () => {
    await clearTrackingData()
    await db.insert(sugarEntries).values({
      amount: 18,
      createdAt: new Date('2026-03-17T15:06:00.000Z')
    })

    const caffeineApp = createTestApp({
      now: new Date('2026-03-17T15:15:00.000Z')
    })

    const createResponse = await caffeineApp.request('/api/caffeine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 120 })
    })

    expect(createResponse.status).toBe(201)

    const dividerResponse = await caffeineApp.request('/api/entry-dividers')
    const dividers = (await dividerResponse.json()) as Array<{
      id: number
      createdAt: string
    }>

    expect(dividerResponse.status).toBe(200)
    expect(dividers).toEqual([])
  })

  it('does not auto-insert a second divider when a recent manual divider is the latest tracked item', async () => {
    await clearTrackingData()
    await db.insert(calorieEntries).values({
      amount: 400,
      createdAt: new Date('2026-03-17T15:00:00.000Z')
    })
    await db.insert(entryDividers).values({
      createdAt: new Date('2026-03-17T15:14:30.000Z')
    })

    const sugarApp = createTestApp({
      now: new Date('2026-03-17T15:20:00.000Z')
    })

    const createResponse = await sugarApp.request('/api/sugar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 12 })
    })

    expect(createResponse.status).toBe(201)

    const dividerResponse = await sugarApp.request('/api/entry-dividers')
    const dividers = (await dividerResponse.json()) as Array<{
      id: number
      createdAt: string
    }>

    expect(dividerResponse.status).toBe(200)
    expect(dividers).toHaveLength(1)
    expect(dividers[0]).toMatchObject({
      createdAt: '2026-03-17 10:14:30'
    })
  })

  it('treats deleting a missing calorie entry as a success', async () => {
    const response = await app.request('/api/calories/999999', {
      method: 'DELETE'
    })

    expect(response.status).toBe(200)
  })

  it('returns unlock status before the first unlock window', async () => {
    await clearTrackingData()

    const unlockApp = createTestApp({
      now: new Date('2026-03-17T13:30:00.000Z')
    })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyTargetCalories: number
      consumedCalories: number
      unlockedCalories: number
      availableCalories: number
      overdrawCalories: number
      nextUnlockAt: string | null
      nextScheduledUnlockCalories: number
      nextEffectiveUnlockCalories: number
      noBorrowUnlockStreak: number
      allCaloriesUnlockedToday: boolean
      timezone: string
      serverNow: string
    }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      dailyTargetCalories: 2000,
      consumedCalories: 0,
      unlockedCalories: 0,
      availableCalories: 0,
      overdrawCalories: 0,
      nextUnlockAt: '2026-03-17T09:00:00.000-05:00',
      nextScheduledUnlockCalories: 500,
      nextEffectiveUnlockCalories: 500,
      noBorrowUnlockStreak: 0,
      allCaloriesUnlockedToday: false,
      timezone,
      serverNow: '2026-03-17T08:30:00.000-05:00'
    })
  })

  it('returns unlock status between unlock windows', async () => {
    await clearTrackingData()
    await db.insert(calorieEntries).values({
      amount: 300,
      createdAt: new Date('2026-03-17T15:15:00.000Z')
    })

    const unlockApp = createTestApp({
      now: new Date('2026-03-17T17:30:00.000Z')
    })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyTargetCalories: number
      consumedCalories: number
      unlockedCalories: number
      availableCalories: number
      overdrawCalories: number
      nextUnlockAt: string | null
      nextScheduledUnlockCalories: number
      nextEffectiveUnlockCalories: number
      noBorrowUnlockStreak: number
      allCaloriesUnlockedToday: boolean
    }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      dailyTargetCalories: 2000,
      consumedCalories: 300,
      unlockedCalories: 1000,
      availableCalories: 700,
      overdrawCalories: 0,
      nextUnlockAt: '2026-03-17T17:00:00.000-05:00',
      nextScheduledUnlockCalories: 500,
      nextEffectiveUnlockCalories: 500,
      noBorrowUnlockStreak: 0,
      allCaloriesUnlockedToday: false
    })
  })

  it('returns unlock status after the final unlock window', async () => {
    await clearTrackingData()
    await db.insert(calorieEntries).values({
      amount: 1900,
      createdAt: new Date('2026-03-17T23:00:00.000Z')
    })

    const unlockApp = createTestApp({
      now: new Date('2026-03-18T02:30:00.000Z')
    })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      unlockedCalories: number
      availableCalories: number
      overdrawCalories: number
      nextUnlockAt: string | null
      nextScheduledUnlockCalories: number
      nextEffectiveUnlockCalories: number
      noBorrowUnlockStreak: number
      allCaloriesUnlockedToday: boolean
    }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      unlockedCalories: 2000,
      availableCalories: 100,
      overdrawCalories: 0,
      nextUnlockAt: null,
      nextScheduledUnlockCalories: 0,
      nextEffectiveUnlockCalories: 0,
      noBorrowUnlockStreak: 0,
      allCaloriesUnlockedToday: true
    })
  })

  it('uses the derived calorie goal when TDEE is available', async () => {
    await seedTdeeFixture()

    const unlockApp = createTestApp({
      now: new Date('2026-03-17T17:30:00.000Z')
    })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyTargetCalories: number
      unlockedCalories: number
      nextScheduledUnlockCalories: number
      nextEffectiveUnlockCalories: number
    }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      dailyTargetCalories: 2750,
      unlockedCalories: 1374,
      nextScheduledUnlockCalories: 687,
      nextEffectiveUnlockCalories: 687
    })
  })

  it('uses the configured calorie deficit when deriving the calorie goal', async () => {
    await seedTdeeFixture()
    await db
      .insert(nutritionGoals)
      .values({ metric: 'calorie_deficit', amount: 300 })
      .onConflictDoUpdate({
        target: nutritionGoals.metric,
        set: { amount: 300 }
      })

    const unlockApp = createTestApp({
      now: new Date('2026-03-17T17:30:00.000Z')
    })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyTargetCalories: number
      unlockedCalories: number
      nextScheduledUnlockCalories: number
      nextEffectiveUnlockCalories: number
    }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      dailyTargetCalories: 2700,
      unlockedCalories: 1350,
      nextScheduledUnlockCalories: 675,
      nextEffectiveUnlockCalories: 675
    })

    await db
      .insert(nutritionGoals)
      .values({ metric: 'calorie_deficit', amount: 250 })
      .onConflictDoUpdate({
        target: nutritionGoals.metric,
        set: { amount: 250 }
      })
  })

  it('uses a manual calorie target instead of the weight-derived goal', async () => {
    await seedTdeeFixture()
    await db.insert(nutritionGoals).values({ metric: 'calorie_target', amount: 2200 })

    const unlockApp = createTestApp({
      now: new Date('2026-03-17T17:30:00.000Z')
    })

    const response = await unlockApp.request('/api/calories/unlock-status')

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      dailyTargetCalories: 2200,
      unlockedCalories: 1100,
      nextScheduledUnlockCalories: 550,
      nextEffectiveUnlockCalories: 550
    })

    await db.delete(nutritionGoals).where(eq(nutritionGoals.metric, 'calorie_target'))
  })

  it('reduces the next unlock when calories are overdrawn', async () => {
    await clearTrackingData()
    await db.insert(calorieEntries).values({
      amount: 1100,
      createdAt: new Date('2026-03-17T15:00:00.000Z')
    })

    const unlockApp = createTestApp({
      now: new Date('2026-03-17T17:30:00.000Z')
    })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      availableCalories: number
      overdrawCalories: number
      nextScheduledUnlockCalories: number
      nextEffectiveUnlockCalories: number
    }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      availableCalories: 0,
      overdrawCalories: 100,
      nextScheduledUnlockCalories: 500,
      nextEffectiveUnlockCalories: 400
    })
  })

  it('zeros out the next unlock when debt exceeds the next scheduled chunk', async () => {
    await clearTrackingData()
    await db.insert(calorieEntries).values({
      amount: 1600,
      createdAt: new Date('2026-03-17T15:00:00.000Z')
    })

    const unlockApp = createTestApp({
      now: new Date('2026-03-17T17:30:00.000Z')
    })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      overdrawCalories: number
      nextScheduledUnlockCalories: number
      nextEffectiveUnlockCalories: number
    }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      overdrawCalories: 600,
      nextScheduledUnlockCalories: 500,
      nextEffectiveUnlockCalories: 0
    })
  })

  it('rounds unlock chunks deterministically and preserves the full daily target', async () => {
    await clearTrackingData()

    const unlockApp = createTestApp({
      now: new Date('2026-03-17T22:30:00.000Z'),
      config: {
        calorieUnlockFallbackGoal: 1001
      }
    })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyTargetCalories: number
      unlockedCalories: number
      nextScheduledUnlockCalories: number
    }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      dailyTargetCalories: 1001,
      unlockedCalories: 750,
      nextScheduledUnlockCalories: 251
    })
  })

  it('returns the default unlock schedule when none has been saved', async () => {
    await db.delete(appSettings)

    const response = await app.request('/api/calories/unlock-schedule')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      slots: [
        { time: '09:00', fraction: 0.25 },
        { time: '12:00', fraction: 0.25 },
        { time: '17:00', fraction: 0.25 },
        { time: '21:00', fraction: 0.25 }
      ],
      isDefault: true
    })
  })

  it('saves an unlock schedule from the app and uses it for unlock status', async () => {
    await clearTrackingData()
    await db.delete(appSettings)

    const saveResponse = await app.request('/api/calories/unlock-schedule', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slots: [
          { time: '11:00', fraction: 0.6 },
          { time: '07:00', fraction: 0.4 }
        ]
      })
    })

    expect(saveResponse.status).toBe(200)
    expect(await saveResponse.json()).toEqual({
      slots: [
        { time: '07:00', fraction: 0.4 },
        { time: '11:00', fraction: 0.6 }
      ],
      isDefault: false
    })

    // 17:00Z is noon in Chicago, so both unlocks have landed.
    const statusResponse = await app.request('/api/calories/unlock-status')
    const status = (await statusResponse.json()) as { unlockedCalories: number; allCaloriesUnlockedToday: boolean }

    expect(status).toMatchObject({ unlockedCalories: 2000, allCaloriesUnlockedToday: true })

    const resetResponse = await app.request('/api/calories/unlock-schedule', { method: 'DELETE' })
    expect(await resetResponse.json()).toMatchObject({ isDefault: true })
  })

  it('rejects an unlock schedule whose fractions do not sum to 1', async () => {
    await db.delete(appSettings)

    const response = await app.request('/api/calories/unlock-schedule', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slots: [
          { time: '09:00', fraction: 0.5 },
          { time: '12:00', fraction: 0.4 }
        ]
      })
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Calorie unlock schedule fractions must sum to 1' })
    expect(await db.select().from(appSettings)).toEqual([])
  })

  it('accepts calorie posts while overdrawn and reports the resulting debt', async () => {
    await clearTrackingData()

    const unlockApp = createTestApp({
      now: new Date('2026-03-17T15:30:00.000Z')
    })

    const createResponse = await unlockApp.request('/api/calories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 800 })
    })

    expect(createResponse.status).toBe(201)

    const statusResponse = await unlockApp.request('/api/calories/unlock-status')
    const body = (await statusResponse.json()) as {
      consumedCalories: number
      unlockedCalories: number
      availableCalories: number
      overdrawCalories: number
      nextScheduledUnlockCalories: number
      nextEffectiveUnlockCalories: number
    }

    expect(statusResponse.status).toBe(200)
    expect(body).toMatchObject({
      consumedCalories: 800,
      unlockedCalories: 500,
      availableCalories: 0,
      overdrawCalories: 300,
      nextScheduledUnlockCalories: 500,
      nextEffectiveUnlockCalories: 200
    })
  })

  it('sends a calorie borrow alert when a post first overdraws from the next unlock', async () => {
    await clearTrackingData()
    const notifierSpy = createNotifierSpy()
    const alertApp = createTestApp({
      now: new Date('2026-03-17T15:30:00.000Z'),
      notifier: notifierSpy.notifier
    })

    const response = await alertApp.request('/api/calories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 800 })
    })

    expect(response.status).toBe(201)
    expect(notifierSpy.sent).toHaveLength(1)
    expect(notifierSpy.sent[0]).toMatchObject({
      subject: 'Calorie alert'
    })
    expect(notifierSpy.sent[0]?.text).toContain('Overdrawn: 300 calories')
    expect(notifierSpy.sent[0]?.text).toContain('Next effective unlock: 200 calories')
  })

  it('sends a calorie daily-limit alert when a post first exceeds the full-day target', async () => {
    await clearTrackingData()
    await db.insert(calorieEntries).values({
      amount: 1900,
      createdAt: new Date('2026-03-17T18:00:00.000Z')
    })

    const notifierSpy = createNotifierSpy()
    const alertApp = createTestApp({
      now: new Date('2026-03-18T03:30:00.000Z'),
      notifier: notifierSpy.notifier
    })

    const response = await alertApp.request('/api/calories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 200 })
    })

    expect(response.status).toBe(201)
    expect(notifierSpy.sent).toHaveLength(1)
    expect(notifierSpy.sent[0]).toMatchObject({
      subject: 'Calorie alert'
    })
    expect(notifierSpy.sent[0]?.text).toContain('Over daily target by: 100 calories')
  })

  it('sends one combined calorie alert when a single post triggers borrow and daily-limit crossings', async () => {
    await clearTrackingData()
    await db.insert(calorieEntries).values({
      amount: 500,
      createdAt: new Date('2026-03-17T14:15:00.000Z')
    })

    const notifierSpy = createNotifierSpy()
    const alertApp = createTestApp({
      now: new Date('2026-03-17T15:30:00.000Z'),
      notifier: notifierSpy.notifier
    })

    const response = await alertApp.request('/api/calories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 1600 })
    })

    expect(response.status).toBe(201)
    expect(notifierSpy.sent).toHaveLength(1)
    expect(notifierSpy.sent[0]?.text).toContain('Overdrawn: 1600 calories')
    expect(notifierSpy.sent[0]?.text).toContain('Over daily target by: 100 calories')
  })

  it('increments the daily goal streak after a completed successful day', async () => {
    await clearTrackingData()
    await addSuccessfulDailyGoalEntries(new Date('2026-03-16T17:00:00.000Z'))

    const unlockApp = createTestApp({ now: new Date('2026-03-17T17:00:00.000Z') })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyGoalStreak: number
      noBorrowUnlockStreak: number
    }

    expect(response.status).toBe(200)
    expect(body.dailyGoalStreak).toBe(1)
    expect(body.noBorrowUnlockStreak).toBe(1)
  })

  it('resets the daily goal streak when protein misses its minimum', async () => {
    await clearTrackingData()
    const entryDate = new Date('2026-03-16T17:00:00.000Z')
    await addEntryAt('calories', entryDate, 1500)
    await addEntryAt('protein', entryDate, 99)
    await addEntryAt('sugar', entryDate, 50)
    await addEntryAt('caffeine', entryDate, 100)
    await addEntryAt('steps', entryDate, 8000)

    const unlockApp = createTestApp({ now: new Date('2026-03-17T17:00:00.000Z') })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyGoalStreak: number
    }

    expect(response.status).toBe(200)
    expect(body.dailyGoalStreak).toBe(0)
  })

  it('resets the daily goal streak when a maximum goal is exceeded', async () => {
    await clearTrackingData()
    const entryDate = new Date('2026-03-16T17:00:00.000Z')
    await addEntryAt('calories', entryDate, 1500)
    await addEntryAt('protein', entryDate, 120)
    await addEntryAt('sugar', entryDate, 81)
    await addEntryAt('caffeine', entryDate, 100)
    await addEntryAt('steps', entryDate, 8000)

    const unlockApp = createTestApp({ now: new Date('2026-03-17T17:00:00.000Z') })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyGoalStreak: number
    }

    expect(response.status).toBe(200)
    expect(body.dailyGoalStreak).toBe(0)
  })

  it('resets the daily goal streak when carbs exceed their maximum', async () => {
    await clearTrackingData()
    const entryDate = new Date('2026-03-16T17:00:00.000Z')
    await addEntryAt('calories', entryDate, 1500)
    await addEntryAt('protein', entryDate, 120)
    await addEntryAt('sugar', entryDate, 50)
    await addEntryAt('carbs', entryDate, 201)

    const unlockApp = createTestApp({ now: new Date('2026-03-17T17:00:00.000Z') })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyGoalStreak: number
    }

    expect(response.status).toBe(200)
    expect(body.dailyGoalStreak).toBe(0)
  })

  it('keeps the daily goal streak when caffeine and steps miss their goals', async () => {
    await clearTrackingData()
    const entryDate = new Date('2026-03-16T17:00:00.000Z')
    await addEntryAt('calories', entryDate, 1500)
    await addEntryAt('protein', entryDate, 120)
    await addEntryAt('sugar', entryDate, 50)
    await addEntryAt('carbs', entryDate, 150)
    await addEntryAt('caffeine', entryDate, 400)
    await addEntryAt('steps', entryDate, 100)

    const unlockApp = createTestApp({ now: new Date('2026-03-17T17:00:00.000Z') })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyGoalStreak: number
    }

    expect(response.status).toBe(200)
    expect(body.dailyGoalStreak).toBe(1)
  })

  it('reports the daily goal streak status with today and recent days', async () => {
    await clearTrackingData()
    await addSuccessfulDailyGoalEntries(new Date('2026-03-16T17:00:00.000Z'))
    await addEntryAt('calories', new Date('2026-03-17T15:00:00.000Z'), 300)
    await addEntryAt('sugar', new Date('2026-03-17T15:00:00.000Z'), 81)

    const statusApp = createTestApp({ now: new Date('2026-03-17T17:00:00.000Z') })
    const response = await statusApp.request('/api/daily-goals/status')
    const body = (await response.json()) as {
      currentStreak: number
      lastBreakDate: string | null
      today: { localDate: string; successful: boolean; metrics: Array<{ metric: string; met: boolean }> }
      recentDays: Array<{ localDate: string; successful: boolean; missing: boolean }>
    }

    expect(response.status).toBe(200)
    expect(body.currentStreak).toBe(1)
    expect(body.today.localDate).toBe('2026-03-17')
    expect(body.today.successful).toBe(false)
    expect(body.today.metrics.map(metric => [metric.metric, metric.met])).toEqual([
      ['calorie', true],
      ['protein', false],
      ['sugar', false],
      ['carbs', true]
    ])
    expect(body.recentDays).toHaveLength(7)
    expect(body.recentDays[0]).toMatchObject({ localDate: '2026-03-16', successful: true, missing: false })
    expect(body.recentDays[1]).toMatchObject({ localDate: '2026-03-15', successful: false, missing: true })
  })

  it('does not rewrite an evaluated daily goal streak after config changes', async () => {
    await clearTrackingData()
    await addSuccessfulDailyGoalEntries(new Date('2026-03-16T17:00:00.000Z'))

    const unlockApp = createTestApp({ now: new Date('2026-03-17T17:00:00.000Z') })
    const firstResponse = await unlockApp.request('/api/calories/unlock-status')
    await expect(firstResponse.json()).resolves.toMatchObject({
      dailyGoalStreak: 1
    })

    await db
      .insert(nutritionGoals)
      .values({ metric: 'protein', amount: 150 })
      .onConflictDoUpdate({
        target: nutritionGoals.metric,
        set: { amount: 150 }
      })

    const secondResponse = await unlockApp.request('/api/calories/unlock-status')
    await expect(secondResponse.json()).resolves.toMatchObject({
      dailyGoalStreak: 1
    })

    await db
      .insert(nutritionGoals)
      .values({ metric: 'protein', amount: 100 })
      .onConflictDoUpdate({
        target: nutritionGoals.metric,
        set: { amount: 100 }
      })
  })

  it('does not count the current in-progress day toward the daily goal streak', async () => {
    await clearTrackingData()
    await addSuccessfulDailyGoalEntries(new Date('2026-03-17T17:00:00.000Z'))

    const unlockApp = createTestApp({ now: new Date('2026-03-17T23:00:00.000Z') })

    const response = await unlockApp.request('/api/calories/unlock-status')
    const body = (await response.json()) as {
      dailyGoalStreak: number
    }

    expect(response.status).toBe(200)
    expect(body.dailyGoalStreak).toBe(0)
  })

  it('breaks the daily goal streak when a completed day is missing', async () => {
    await clearTrackingData()
    await addSuccessfulDailyGoalEntries(new Date('2026-03-16T17:00:00.000Z'))

    const firstApp = createTestApp({ now: new Date('2026-03-17T17:00:00.000Z') })
    const firstResponse = await firstApp.request('/api/calories/unlock-status')
    await expect(firstResponse.json()).resolves.toMatchObject({
      dailyGoalStreak: 1
    })

    const secondApp = createTestApp({ now: new Date('2026-03-19T17:00:00.000Z') })
    const secondResponse = await secondApp.request('/api/calories/unlock-status')
    await expect(secondResponse.json()).resolves.toMatchObject({
      dailyGoalStreak: 0
    })
  })

  it('upserts and deletes weight entries by local date', async () => {
    const firstResponse = await app.request('/api/weight', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 185.5 })
    })

    expect(firstResponse.status).toBe(201)

    const secondResponse = await app.request('/api/weight', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 184.9 })
    })

    expect(secondResponse.status).toBe(201)

    const listResponse = await app.request('/api/weight')
    const entries = (await listResponse.json()) as Array<{
      amount: number
      createdAt: string
    }>

    expect(entries[0]).toEqual({
      amount: 184.9,
      createdAt: '2026-03-17'
    })

    const deleteResponse = await app.request('/api/weight/2026-03-17', {
      method: 'DELETE'
    })

    expect(deleteResponse.status).toBe(200)
  })

  it('treats deleting a missing weight entry as a success', async () => {
    const response = await app.request('/api/weight/2026-03-17', {
      method: 'DELETE'
    })

    expect(response.status).toBe(200)
  })

  it('creates, lists, and deletes protein entries for the current local day', async () => {
    await db.insert(proteinEntries).values({
      amount: 25,
      createdAt: new Date('2026-03-17T04:59:59.000Z')
    })

    const createResponse = await app.request('/api/protein', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 40 })
    })

    expect(createResponse.status).toBe(201)

    const listResponse = await app.request('/api/protein')
    const entries = (await listResponse.json()) as Array<{
      id: number
      amount: number
      createdAt: string
    }>

    expect(listResponse.status).toBe(200)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      amount: 40,
      createdAt: '2026-03-17 12:00:00'
    })

    const deleteResponse = await app.request(`/api/protein/${entries[0].id}`, {
      method: 'DELETE'
    })

    expect(deleteResponse.status).toBe(200)
  })

  it('treats deleting a missing protein entry as a success', async () => {
    const response = await app.request('/api/protein/999999', {
      method: 'DELETE'
    })

    expect(response.status).toBe(200)
  })

  it('does not change nutrition entries or trigger alerts when inserting a divider', async () => {
    await clearTrackingData()
    await db.insert(proteinEntries).values({
      amount: 40,
      createdAt: new Date('2026-03-17T15:00:00.000Z')
    })
    await db.insert(sugarEntries).values({
      amount: 18,
      createdAt: new Date('2026-03-17T15:05:00.000Z')
    })
    await db.insert(caffeineEntries).values({
      amount: 120,
      createdAt: new Date('2026-03-17T15:10:00.000Z')
    })

    const notifierSpy = createNotifierSpy()
    const dividerApp = createTestApp({
      notifier: notifierSpy.notifier
    })

    const beforeProteinResponse = await dividerApp.request('/api/protein')
    const beforeSugarResponse = await dividerApp.request('/api/sugar')
    const beforeCaffeineResponse = await dividerApp.request('/api/caffeine')

    const beforeProtein = (await beforeProteinResponse.json()) as Array<{ amount: number; createdAt: string }>
    const beforeSugar = (await beforeSugarResponse.json()) as Array<{ amount: number; createdAt: string }>
    const beforeCaffeine = (await beforeCaffeineResponse.json()) as Array<{ amount: number; createdAt: string }>

    const createResponse = await dividerApp.request('/api/entry-dividers', {
      method: 'POST'
    })

    expect(createResponse.status).toBe(201)
    expect(notifierSpy.sent).toHaveLength(0)

    const afterProteinResponse = await dividerApp.request('/api/protein')
    const afterSugarResponse = await dividerApp.request('/api/sugar')
    const afterCaffeineResponse = await dividerApp.request('/api/caffeine')

    expect(afterProteinResponse.status).toBe(200)
    expect(afterSugarResponse.status).toBe(200)
    expect(afterCaffeineResponse.status).toBe(200)
    await expect(afterProteinResponse.json()).resolves.toEqual(beforeProtein)
    await expect(afterSugarResponse.json()).resolves.toEqual(beforeSugar)
    await expect(afterCaffeineResponse.json()).resolves.toEqual(beforeCaffeine)
    await clearTrackingData()
  })

  it('creates, lists, and deletes sugar entries for the current local day', async () => {
    await db.insert(sugarEntries).values({
      amount: 12,
      createdAt: new Date('2026-03-17T04:59:59.000Z')
    })

    const createResponse = await app.request('/api/sugar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 18 })
    })

    expect(createResponse.status).toBe(201)

    const listResponse = await app.request('/api/sugar')
    const entries = (await listResponse.json()) as Array<{
      id: number
      amount: number
      createdAt: string
    }>

    expect(listResponse.status).toBe(200)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      amount: 18,
      createdAt: '2026-03-17 12:00:00'
    })

    const deleteResponse = await app.request(`/api/sugar/${entries[0].id}`, {
      method: 'DELETE'
    })

    expect(deleteResponse.status).toBe(200)
  })

  it('treats deleting a missing sugar entry as a success', async () => {
    const response = await app.request('/api/sugar/999999', {
      method: 'DELETE'
    })

    expect(response.status).toBe(200)
  })

  it('sends a sugar alert only when an entry crosses the daily limit', async () => {
    await clearTrackingData()
    await db.insert(sugarEntries).values({
      amount: 70,
      createdAt: new Date('2026-03-17T14:00:00.000Z')
    })

    const notifierSpy = createNotifierSpy()
    const alertApp = createTestApp({
      notifier: notifierSpy.notifier
    })

    const underLimitResponse = await alertApp.request('/api/sugar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 5 })
    })

    expect(underLimitResponse.status).toBe(201)
    expect(notifierSpy.sent).toHaveLength(0)

    const crossingResponse = await alertApp.request('/api/sugar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 10 })
    })

    expect(crossingResponse.status).toBe(201)
    expect(notifierSpy.sent).toHaveLength(1)
    expect(notifierSpy.sent[0]).toMatchObject({
      subject: 'Sugar limit exceeded'
    })
    expect(notifierSpy.sent[0]?.text).toContain('Daily total: 85 g')
  })

  it('creates, lists, and deletes caffeine entries for the current local day', async () => {
    await db.insert(caffeineEntries).values({
      amount: 80,
      createdAt: new Date('2026-03-17T04:59:59.000Z')
    })

    const createResponse = await app.request('/api/caffeine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 120 })
    })

    expect(createResponse.status).toBe(201)

    const listResponse = await app.request('/api/caffeine')
    const entries = (await listResponse.json()) as Array<{
      id: number
      amount: number
      createdAt: string
    }>

    expect(listResponse.status).toBe(200)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      amount: 120,
      createdAt: '2026-03-17 12:00:00'
    })

    const deleteResponse = await app.request(`/api/caffeine/${entries[0].id}`, {
      method: 'DELETE'
    })

    expect(deleteResponse.status).toBe(200)
  })

  it('treats deleting a missing caffeine entry as a success', async () => {
    const response = await app.request('/api/caffeine/999999', {
      method: 'DELETE'
    })

    expect(response.status).toBe(200)
  })

  it('creates, lists, and deletes step entries for the current local day', async () => {
    await db.insert(stepsEntries).values({
      amount: 2500,
      createdAt: new Date('2026-03-17T04:59:59.000Z')
    })

    const createResponse = await app.request('/api/steps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 4200 })
    })

    expect(createResponse.status).toBe(201)

    const listResponse = await app.request('/api/steps')
    const entries = (await listResponse.json()) as Array<{
      id: number
      amount: number
      createdAt: string
    }>

    expect(listResponse.status).toBe(200)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      amount: 4200,
      createdAt: '2026-03-17 12:00:00'
    })

    const deleteResponse = await app.request(`/api/steps/${entries[0].id}`, {
      method: 'DELETE'
    })

    expect(deleteResponse.status).toBe(200)
  })

  it('treats deleting a missing step entry as a success', async () => {
    const response = await app.request('/api/steps/999999', {
      method: 'DELETE'
    })

    expect(response.status).toBe(200)
  })

  it('sends a caffeine alert only on the first over-limit post for the day', async () => {
    await clearTrackingData()
    await db.insert(caffeineEntries).values({
      amount: 260,
      createdAt: new Date('2026-03-17T14:00:00.000Z')
    })

    const notifierSpy = createNotifierSpy()
    const alertApp = createTestApp({
      notifier: notifierSpy.notifier
    })

    const crossingResponse = await alertApp.request('/api/caffeine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 30 })
    })

    expect(crossingResponse.status).toBe(201)
    expect(notifierSpy.sent).toHaveLength(1)
    expect(notifierSpy.sent[0]).toMatchObject({
      subject: 'Caffeine limit exceeded'
    })
    expect(notifierSpy.sent[0]?.text).toContain('Daily total: 290 mg')

    const alreadyOverResponse = await alertApp.request('/api/caffeine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 20 })
    })

    expect(alreadyOverResponse.status).toBe(201)
    expect(notifierSpy.sent).toHaveLength(1)
  })

  it('does not send alerts for delete routes', async () => {
    await clearTrackingData()
    const notifierSpy = createNotifierSpy()
    const alertApp = createTestApp({
      notifier: notifierSpy.notifier
    })

    const [calorieEntry] = await db
      .insert(calorieEntries)
      .values({
        amount: 600,
        createdAt: now
      })
      .returning()
    const [sugarEntry] = await db
      .insert(sugarEntries)
      .values({
        amount: 90,
        createdAt: now
      })
      .returning()

    expect(calorieEntry).toBeDefined()
    expect(sugarEntry).toBeDefined()

    const calorieDeleteResponse = await alertApp.request(`/api/calories/${calorieEntry?.id}`, {
      method: 'DELETE'
    })
    const sugarDeleteResponse = await alertApp.request(`/api/sugar/${sugarEntry?.id}`, {
      method: 'DELETE'
    })

    expect(calorieDeleteResponse.status).toBe(200)
    expect(sugarDeleteResponse.status).toBe(200)
    expect(notifierSpy.sent).toHaveLength(0)
  })

  it('keeps writes successful when alert sending fails', async () => {
    await clearTrackingData()
    await db.insert(sugarEntries).values({
      amount: 75,
      createdAt: new Date('2026-03-17T14:00:00.000Z')
    })

    const notifierSpy = createNotifierSpy({ fail: true })
    const alertApp = createTestApp({
      notifier: notifierSpy.notifier
    })
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const response = await alertApp.request('/api/sugar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 10 })
      })

      expect(response.status).toBe(201)
      expect(notifierSpy.sent).toHaveLength(1)

      const listResponse = await alertApp.request('/api/sugar')
      const entries = (await listResponse.json()) as Array<{ amount: number }>

      expect(entries.some(entry => entry.amount === 10)).toBe(true)
    } finally {
      consoleErrorSpy.mockRestore()
    }
  })

  it('skips alerts entirely when no notifier is configured', async () => {
    await clearTrackingData()
    await db.insert(sugarEntries).values({
      amount: 75,
      createdAt: new Date('2026-03-17T14:00:00.000Z')
    })

    const alertApp = createTestApp()
    const response = await alertApp.request('/api/sugar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 10 })
    })

    expect(response.status).toBe(201)
  })

  it('estimates TDEE and trend weight from the calorie and weight history', async () => {
    await seedTdeeFixture()

    const response = await app.request('/api/tdee')
    const body = (await response.json()) as {
      amount: number
      amountMargin: number
      lossIn2Weeks: number
      trendWeight: number
      trend: { date: string; weight: number }[]
    }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({
      amount: 3000,
      eatenPerDay: 2500,
      scaleWeight: 198,
      trendWeight: 198,
      goalWeight: 189,
      calorieDeficit: 250,
      calorieTarget: null,
      legacy: {
        amount: 3000,
        lossIn2Weeks: 2,
        eatenPerDay: 2500
      }
    })
    expect(body.lossIn2Weeks).toBeCloseTo(2, 1)
    expect(body.amountMargin).toBeGreaterThan(0)
    expect(body.trend).toHaveLength(28)
    expect(body.trend.at(-1)).toEqual({ date: '2026-03-17', weight: 198 })
  })

  it('falls back to the configured goal weight, then uses a saved one', async () => {
    await db.delete(appSettings)

    const initial = await app.request('/api/goal-weight')
    expect(initial.status).toBe(200)
    await expect(initial.json()).resolves.toEqual({ goalWeight: 189 })

    const saved = await app.request('/api/goal-weight', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goalWeight: 191.5 })
    })
    expect(saved.status).toBe(200)
    await expect(saved.json()).resolves.toEqual({ goalWeight: 191.5 })

    const reread = await app.request('/api/goal-weight')
    await expect(reread.json()).resolves.toEqual({ goalWeight: 191.5 })

    const tdee = await app.request('/api/tdee')
    await expect(tdee.json()).resolves.toMatchObject({ goalWeight: 191.5 })

    await db.delete(appSettings)
  })

  it('rejects a goal weight that is not a positive number', async () => {
    for (const goalWeight of [0, -5, 'heavy']) {
      const response = await app.request('/api/goal-weight', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goalWeight })
      })
      expect(response.status).toBe(400)
    }
  })

  it('returns zeros for TDEE when weight history is missing', async () => {
    await db.delete(calorieEntries)
    await db.delete(proteinEntries)
    await db.delete(sugarEntries)
    await db.delete(caffeineEntries)
    await db.delete(stepsEntries)
    await db.delete(weightEntries)

    const response = await app.request('/api/tdee')

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      amount: 0,
      amountMargin: 0,
      lossIn2Weeks: 0,
      eatenPerDay: 0,
      scaleWeight: null,
      trendWeight: null,
      trendWeightMargin: null,
      trend: [],
      legacy: {
        amount: 0,
        lossIn2Weeks: 0,
        eatenPerDay: 0
      },
      goalWeight: 189,
      calorieDeficit: 250,
      calorieTarget: null
    })
  })
})

describe('carbs entries', () => {
  it('creates and lists carbs entries and records them on the daily goal day', async () => {
    await clearTrackingData()

    const createResponse = await app.request('/api/carbs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 45 })
    })

    expect(createResponse.status).toBe(201)
    await expect(createResponse.json()).resolves.toMatchObject({ amount: 45 })

    const listResponse = await app.request('/api/carbs')
    expect(listResponse.status).toBe(200)
    await expect(listResponse.json()).resolves.toMatchObject([{ amount: 45 }])

    const goalDays = await db.select().from(dailyGoalDays)
    expect(goalDays).toHaveLength(1)
    expect(goalDays[0]).toMatchObject({ carbsTotal: 45, carbsGoal: 200 })

    await clearTrackingData()
  })
})

describe('sodium entries', () => {
  it('creates and lists sodium entries without touching the daily goal streak', async () => {
    await clearTrackingData()

    const createResponse = await app.request('/api/sodium', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 640 })
    })

    expect(createResponse.status).toBe(201)
    await expect(createResponse.json()).resolves.toMatchObject({ amount: 640 })

    const listResponse = await app.request('/api/sodium')
    expect(listResponse.status).toBe(200)
    await expect(listResponse.json()).resolves.toMatchObject([{ amount: 640 }])

    const goalDays = await db.select().from(dailyGoalDays)
    expect(goalDays).toEqual([])

    await clearTrackingData()
  })
})

describe('fiber entries', () => {
  it('creates and lists fiber entries without touching the daily goal streak', async () => {
    await clearTrackingData()

    const createResponse = await app.request('/api/fiber', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 8 })
    })

    expect(createResponse.status).toBe(201)
    await expect(createResponse.json()).resolves.toMatchObject({ amount: 8 })

    const listResponse = await app.request('/api/fiber')
    expect(listResponse.status).toBe(200)
    await expect(listResponse.json()).resolves.toMatchObject([{ amount: 8 }])

    const goalDays = await db.select().from(dailyGoalDays)
    expect(goalDays).toEqual([])

    await clearTrackingData()
  })
})

describe('weight entries', () => {
  async function postWeight(body: object) {
    return app.request('/api/weight', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
  }

  it('logs today by default and upserts a past date when one is given', async () => {
    await clearTrackingData()

    expect((await postWeight({ amount: 200.4 })).status).toBe(201)
    expect((await postWeight({ amount: 201.2, date: '2026-03-15' })).status).toBe(201)
    expect((await postWeight({ amount: 201.0, date: '2026-03-15' })).status).toBe(201)

    const listResponse = await app.request('/api/weight')
    await expect(listResponse.json()).resolves.toEqual([
      { amount: 200.4, createdAt: '2026-03-17' },
      { amount: 201.0, createdAt: '2026-03-15' }
    ])

    await clearTrackingData()
  })

  it('rejects future and malformed dates', async () => {
    expect((await postWeight({ amount: 200, date: '2026-03-18' })).status).toBe(400)
    expect((await postWeight({ amount: 200, date: '2026-13-45' })).status).toBe(400)
    expect((await postWeight({ amount: 200, date: 'yesterday' })).status).toBe(400)
  })
})

describe('hide weight setting', () => {
  it('defaults to off and saves a toggle', async () => {
    await db.delete(appSettings)

    await expect((await app.request('/api/hide-weight')).json()).resolves.toEqual({ hideWeight: false })

    const saveResponse = await app.request('/api/hide-weight', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hideWeight: true })
    })
    expect(saveResponse.status).toBe(200)
    await expect((await app.request('/api/hide-weight')).json()).resolves.toEqual({ hideWeight: true })

    const badResponse = await app.request('/api/hide-weight', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hideWeight: 'yes' })
    })
    expect(badResponse.status).toBe(400)

    await db.delete(appSettings)
  })
})
