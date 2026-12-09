import { describe, expect, it } from 'vitest'
import { newBotRecord } from './bot-new-record'

describe('newBotRecord', () => {
  it('keeps Orchimera AI employee identity on the native Bot record', () => {
    const orchimeraEmployee = { role: '営業担当', project: '顧客フォロー' }
    expect(newBotRecord({ name: 'みなみ', orchimeraEmployee }, 100).orchimeraEmployee).toEqual(
      orchimeraEmployee
    )
  })
})
