import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import LifeLogView from '../src/components/LifeLogView'
import { periodStart, toDateInput } from '../src/components/LifeLog/helpers'
import { fetchLifeLogStats, lifelogSummary } from '../src/lib/api'

vi.mock('../src/lib/api', () => ({
  fetchLifeLogStats: vi.fn(),
  getSettings: async () => ({}),
  lifelogSummary: { drafts: vi.fn(), getDraft: vi.fn(), generate: vi.fn(), confirm: vi.fn() }
}))
vi.mock('../src/components/SettingsView', () => ({ default: () => null }))
vi.mock('../src/components/LifeLog/SettingsTab', () => ({ default: () => null }))
vi.mock('../src/components/LifeLog/OverviewTab', () => ({ default: () => null }))
vi.mock('../src/components/LifeLog/TimelineTab', () => ({ default: () => null }))
vi.mock('../src/components/LifeLog/StatsTab', () => ({ default: () => null }))
vi.mock('../src/components/LifeLog/HistoryTab', () => ({ default: () => null }))
vi.mock('../src/components/LifeLog/WorkReport', () => ({ default: ({ body }) => <p>{body.headline}</p> }))

const date = () => screen.getByLabelText('选择日期')
const click = async name => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const mount = async () => act(async () => { render(<LifeLogView />) })
const drafts = ['day','week','month'].map(kind => {
  const from = periodStart(kind, new Date(2026, 11, 31))
  return { draftId: kind, kind, range:{from}, label:kind + toDateInput(from), summary:{headline:kind + ' summary'} }
})
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026,11,31,23,59,59))
  fetchLifeLogStats.mockImplementation(async ({kind,anchor})=>({
    ok:true, report:{kind, label:kind + toDateInput(anchor), range:{from:anchor}, totals:{sessionMs:5000}}
  }))
  lifelogSummary.drafts.mockResolvedValue({ok:true,drafts})
  lifelogSummary.getDraft.mockImplementation(async ({draftId})=>({ok:true,draftId,draft:drafts.find(d=>d.draftId===draftId)}))
})
afterEach(() => { cleanup();vi.useRealTimers();vi.resetAllMocks() })

it('updates the date, picker limits and unconfirmed report at local midnight without generating anything',async()=>{
  await mount()
  await click('AI 工作报告')
  expect(screen.getByText('day summary')).toBeInTheDocument()
  await act(async()=>{await vi.advanceTimersByTimeAsync(1200)})
  expect(date()).toHaveValue('2027-01-01')
  expect(date()).toHaveAttribute('max','2027-01-01')
  expect(screen.queryByText('day summary')).toBeNull()
  expect(screen.queryByText('确认并归档')).toBeNull()
  expect(lifelogSummary.generate).not.toHaveBeenCalled()
  expect(lifelogSummary.confirm).not.toHaveBeenCalled()
})
it('preserves an explicitly chosen date on wake and clamps navigation to the current week',async()=>{
  await mount()
  await click('上一日')
  vi.setSystemTime(new Date(2027,0,4,9))
  await act(async()=>{window.dispatchEvent(new Event('focus'))})
  expect(date()).toHaveValue('2026-12-30')
  expect(date()).toHaveAttribute('max','2027-01-04')
  await click('周')
  await click('下一周')
  expect(date()).toHaveValue('2027-01-04')
  expect(screen.getByRole('button',{name:'下一周'})).toBeDisabled()
})
it('restores only a matching draft and clears a pending confirmation when changing periods',async()=>{
  await mount()
  await click('AI 工作报告')
  await click('确认并归档')
  await click('周')
  expect(screen.queryByText('确认归档')).toBeNull()
  expect(screen.getByText('week summary')).toBeInTheDocument()
  await click('月')
  expect(screen.getByText('month summary')).toBeInTheDocument()
  await click('上一月')
  expect(screen.queryByText('month summary')).toBeNull()
  expect(screen.getByText('还没有这段时间的报告')).toBeInTheDocument()
  expect(lifelogSummary.confirm).not.toHaveBeenCalled()
})
it('ignores a late draft from the previous period',async()=>{
  let finish
  lifelogSummary.getDraft.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  await mount()
  await click('AI 工作报告')
  await click('月')
  await act(async()=>finish({ok:true,draftId:'day',draft:drafts[0]}))
  expect(screen.queryByText('day summary')).toBeNull()
  expect(screen.getByText('month summary')).toBeInTheDocument()
})
