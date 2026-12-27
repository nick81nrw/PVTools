import {
  calculateConsumption,
  generateDayTimeValues,
  normalizeHourlyRadiation,
} from './energyFlow.js'
import {
  batteryPowerLimits,
  checkEnergyBalance,
  paybackYears,
  resolveLimits,
  simulateBatterySizes,
} from './simulation.js'
import { factorFunction, PROFILEBASE, SLPH0 } from './SLP.js'
import regressionDb from './regression.json'
import seriescalc from './seriescalc.json'

const input = {
  yearlyConsumption: 5000,
  consumptionCosts: 0.32,
  feedInCompensation: 0.086,
  installationCostsWithoutBattery: 10000,
  batteryCostsPerKwh: 500,
  batteryLoadEfficiency: 99,
  batteryUnloadEfficiency: 99,
  batterySocMinPercent: 10,
  year: 2020,
  maxPowerGenerationInverter: 5000,
  maxPowerGenerationBattery: 0,
  maxPowerLoadBattery: 0,
  maxPowerFeedIn: 0,
  amortizationYears: 20,
  linearDegrationModules: 0.5,
  linearConsumptionChange: 0.5,
  linearConsumptionCostsChange: 0,
  linearSelfUseRateChange: 0,
}

const powerGenAndConsumption = generateDayTimeValues({
  consumption: calculateConsumption({
    year: 2020,
    consumptionYear: input.yearlyConsumption,
    profile: SLPH0,
    profileBase: PROFILEBASE,
    factorFunction,
  }),
  powerGeneration: normalizeHourlyRadiation(seriescalc.outputs.hourly),
  year: 2020,
})

const results = simulateBatterySizes({
  powerGenAndConsumption,
  input,
  batterySizes: [2000, 6000, 12000],
  regressionDb,
})

const KEYS = [
  'size',
  'generationYear',
  'consumptionYear',
  'selfUsedEnergy',
  'fedInPower',
  'gridUsedEnergy',
  'selfSufficiencyRate',
  'selfUseRate',
  'costSavings',
  'amortization',
  'costSavingsBattery',
  'batteryAmortization',
]

describe('simulateBatterySizes', () => {
  test('returns one result per size plus the case without battery', () => {
    expect(results.map((r) => r.size)).toEqual([1, 2000, 6000, 12000])
  })

  test('energy balance holds for every size', () => {
    results.forEach((r) => {
      expect(r.selfUsedEnergy + r.gridUsedEnergy).toBeCloseTo(
        r.consumptionYear,
        6,
      )
      expect(r.energyFlow).toHaveLength(powerGenAndConsumption.length)
      expect(r.monthlyData).toHaveLength(12)
    })
  })

  test('a bigger battery increases self sufficiency', () => {
    for (let i = 1; i < results.length; i++) {
      expect(results[i].selfSufficiencyRate).toBeGreaterThan(
        results[i - 1].selfSufficiencyRate,
      )
    }
  })

  test('key figures stay unchanged', () => {
    const rounded = results.map((r) =>
      Object.fromEntries(KEYS.map((k) => [k, Number(r[k].toFixed(4))])),
    )
    expect(rounded).toMatchSnapshot()
  })
})

describe('battery usage', () => {
  test('full cycles are the discharged energy divided by the capacity', () => {
    results.slice(1).forEach((r) => {
      expect(r.fullCycles).toBeCloseTo((r.batteryDischarge * 1000) / r.size, 9)
      expect(r.fullCycles).toBeGreaterThan(0)
    })
    expect(results[0].fullCycles).toBe(0)
  })

  test('state of charge stays between the minimum and the capacity', () => {
    results.slice(1).forEach((r) => {
      expect(r.socMinPercent).toBeGreaterThanOrEqual(
        input.batterySocMinPercent - 1e-9,
      )
      expect(r.socMaxPercent).toBeLessThanOrEqual(100 + 1e-9)
      expect(r.socMaxPercent).toBeGreaterThan(r.socMinPercent)
    })
  })

  test('every hour has the state of charge before and after', () => {
    const rows = results[1].energyFlow
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].batterySoc).toBe(rows[i - 1].newBatterySoc)
    }
    expect(Object.keys(rows[0]).slice(0, 3)).toEqual([
      'dayTime',
      'batterySoc',
      'newBatterySoc',
    ])
  })
})

describe('energy balance', () => {
  test('holds for every battery size', () => {
    results.forEach((r) => {
      expect(r.balance.ok).toBe(true)
    })
  })

  test('detects energy that got lost', () => {
    const rows = results[2].energyFlow.map((row) => ({ ...row }))
    rows[4000] = {
      ...rows[4000],
      feedInEnergyGrid: rows[4000].feedInEnergyGrid + 50,
    }
    expect(checkEnergyBalance(rows, 2000 * 0.1).ok).toBe(false)
  })

  test('battery charge and discharge are reported', () => {
    expect(results[0].batteryCharge).toBe(0)
    expect(results[1].batteryCharge).toBeGreaterThan(0)
    expect(results[1].batteryDischarge).toBeGreaterThan(0)
  })
})

describe('limits', () => {
  const roofs = [{ peakpower: 8000 }, { peakpower: 4000 }]

  test('inverter: auto uses the installed PV power', () => {
    expect(resolveLimits({ roofs, inverterMode: 'auto' }).inverterPower).toBe(
      12000,
    )
    expect(
      resolveLimits({
        roofs,
        inverterMode: 'manual',
        maxPowerGenerationInverter: 5000,
      }).inverterPower,
    ).toBe(5000)
    expect(resolveLimits({ roofs, inverterMode: 'none' }).inverterPower).toBe(0)
  })

  test('feed-in: none, fixed, percent and zero', () => {
    expect(resolveLimits({ roofs, feedInMode: 'none' }).feedInLimit).toBe(
      Infinity,
    )
    expect(
      resolveLimits({ roofs, feedInMode: 'watt', maxPowerFeedIn: 800 })
        .feedInLimit,
    ).toBe(800)
    expect(
      resolveLimits({ roofs, feedInMode: 'percent', feedInPercent: 60 })
        .feedInLimit,
    ).toBe(7200)
    expect(resolveLimits({ roofs, feedInMode: 'zero' }).feedInLimit).toBe(0)
  })

  test('inputs saved before the modes existed keep their meaning', () => {
    expect(
      resolveLimits({ roofs, maxPowerGenerationInverter: 5000 }).inverterPower,
    ).toBe(5000)
    expect(resolveLimits({ roofs, maxPowerFeedIn: 0 }).feedInLimit).toBe(
      Infinity,
    )
    expect(resolveLimits({ roofs, maxPowerFeedIn: 4600 }).feedInLimit).toBe(
      4600,
    )
  })

  test('zero feed-in never feeds into the grid', () => {
    const [, withBattery] = simulateBatterySizes({
      powerGenAndConsumption,
      input: { ...input, roofs, feedInMode: 'zero' },
      batterySizes: [6000],
      regressionDb,
    })
    expect(withBattery.fedInPower).toBe(0)
    expect(withBattery.missedFeedInPowerGrid).toBeGreaterThan(0)
    expect(withBattery.balance.ok).toBe(true)
  })
})

describe('payback', () => {
  test('is Infinity without savings', () => {
    expect(paybackYears(1000, 0)).toBe(Infinity)
    expect(paybackYears(1000, -50)).toBe(Infinity)
    expect(paybackYears(1000, 100)).toBe(10)
  })
})

describe('legacy hour model', () => {
  test('key figures stay unchanged', () => {
    const legacy = simulateBatterySizes({
      powerGenAndConsumption,
      input: { ...input, hourModel: 'legacyRegression' },
      batterySizes: [2000, 6000, 12000],
      regressionDb,
    })
    legacy.forEach((r) => expect(r.balance.ok).toBe(true))
    const rounded = legacy.map((r) =>
      Object.fromEntries(KEYS.map((k) => [k, Number(r[k].toFixed(4))])),
    )
    expect(rounded).toMatchSnapshot()
  })
})

describe('battery coupling', () => {
  const simulate = (overrides) =>
    simulateBatterySizes({
      powerGenAndConsumption,
      input: { ...input, ...overrides },
      batterySizes: [2000, 6000],
      regressionDb,
    })
  const small = { inverterMode: 'manual', maxPowerGenerationInverter: 800 }
  const ac = simulate({ ...small, batteryCoupling: 'ac' })
  const dc = simulate({ ...small, batteryCoupling: 'dc' })

  test('without battery the coupling makes no difference', () => {
    expect(dc[0].selfUsedEnergy).toBeCloseTo(ac[0].selfUsedEnergy, 0)
    expect(dc[0].fedInPower).toBeCloseTo(ac[0].fedInPower, 0)
  })

  test('with a small inverter DC coupling loses less PV energy', () => {
    for (const i of [1, 2]) {
      expect(dc[i].missedInverterPower).toBeLessThan(ac[i].missedInverterPower)
      expect(dc[i].fedInPower).toBeGreaterThan(ac[i].fedInPower)
      expect(dc[i].balance.ok).toBe(true)
    }
  })

  test('without an inverter limit both are the same', () => {
    const none = { inverterMode: 'none' }
    expect(simulate({ ...none, batteryCoupling: 'dc' })[2].costSavings).toBe(
      simulate({ ...none, batteryCoupling: 'ac' })[2].costSavings,
    )
  })

  test('the balance holds with heat pump and car charged with surplus', () => {
    simulate({
      ...small,
      batteryCoupling: 'dc',
      heatPumpEnabled: true,
      heatPumpMode: 'consumption',
      heatPumpConsumption: 3000,
      heatPumpJaz: 3.5,
      heatPumpHeatingLimit: 15,
      heatPumpArea: 140,
      heatPumpBuilding: 'renovated',
      heatPumpPersons: 3,
      evEnabled: true,
      evKmPerYear: 12000,
      evConsumption: 18,
      evHomeShare: 80,
      evPower: 11000,
      evBatteryKwh: 60,
      evPresence: 'home',
      evChargingMode: 'surplus',
    }).forEach((r) => expect(r.balance.ok).toBe(true))
  })
})

describe('battery power', () => {
  test('in watt it is the same for every size', () => {
    const watt = { maxPowerLoadBattery: 3000, maxPowerGenerationBattery: 2000 }
    expect(batteryPowerLimits(5000, watt)).toEqual({
      charge: 3000,
      discharge: 2000,
    })
    expect(batteryPowerLimits(10000, watt)).toEqual(
      batteryPowerLimits(5000, watt),
    )
  })

  test('as C rate it grows with the capacity, 0 = no limit', () => {
    const cRate = {
      batteryPowerMode: 'cRate',
      batteryLoadCRate: 0.5,
      batteryUnloadCRate: 0,
      maxPowerLoadBattery: 100,
    }
    expect(batteryPowerLimits(5000, cRate)).toEqual({
      charge: 2500,
      discharge: 0,
    })
    expect(batteryPowerLimits(10000, cRate).charge).toBe(5000)
  })

  test('the simulation applies the C rate to every size', () => {
    const results = simulateBatterySizes({
      powerGenAndConsumption,
      input: {
        ...input,
        batteryPowerMode: 'cRate',
        batteryLoadCRate: 0.2,
        batteryUnloadCRate: 0.2,
      },
      batterySizes: [2000, 6000],
      regressionDb,
    })
    results.slice(1).forEach((r) => {
      const max = Math.max(...r.energyFlow.map((row) => row.batteryCharge))
      expect(max).toBeCloseTo(r.size * 0.2, 6)
      expect(r.balance.ok).toBe(true)
    })
  })
})
