import React from 'react'
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
const calls=vi.hoisted(()=>({minimize:vi.fn(),maximize:vi.fn(),close:vi.fn(),isMaximized:vi.fn(async()=>true),remove:vi.fn()}))
vi.mock('../src/lib/api',()=>({winControl:{...calls,onMaximizeChange:()=>calls.remove}}))
vi.mock('../src/lib/i18n',()=>({useI18n:()=>({t:key=>({win_minimize:'最小化',win_maximize:'最大化',win_restore:'还原',win_close:'关闭'})[key]})}))
import WindowControls from '../src/components/WindowControls'
afterEach(()=>{cleanup();vi.clearAllMocks()})
it('uses the shared window actions and reflects maximized state',async()=>{
 const {unmount}=render(<WindowControls/>)
 await waitFor(()=>expect(screen.getByRole('button',{name:'还原'})).toBeTruthy())
 fireEvent.click(screen.getByRole('button',{name:'最小化'}));fireEvent.click(screen.getByRole('button',{name:'还原'}));fireEvent.click(screen.getByRole('button',{name:'关闭'}))
 expect(calls.minimize).toHaveBeenCalledOnce();expect(calls.maximize).toHaveBeenCalledOnce();expect(calls.close).toHaveBeenCalledOnce()
 unmount();expect(calls.remove).toHaveBeenCalledOnce()
})

import {WorkspaceFrame} from '../src/components/WorkspaceFrame'
import PageHeader from '../src/components/PageHeader'
it('keeps the actual caption and controls mounted across toolbar replacements',async()=>{
  function Page({name}){return <PageHeader title={name} />}
  const show=name=><WorkspaceFrame><Page key={name} name={name}/></WorkspaceFrame>
  const {rerender}=render(show('库存'))
  const bar=screen.getByRole('banner'),buttons=screen.getAllByRole('button'),title=screen.getByRole('heading')
  await screen.findByTitle('还原')
  for(const name of ['过期预警','位置地图','统计','LifeLog','设置','帮助','电子材料库','库存']){
    rerender(show(name))
    expect(screen.getByRole('banner')).toBe(bar)
    expect(screen.getByRole('heading', {name})).toBe(title)
    expect(screen.getAllByRole('button')).toHaveLength(3)
    screen.getAllByRole('button').forEach((b,i)=>{
      expect(b).toBe(buttons[i])
      expect(b.querySelector('svg')).toHaveAttribute('viewBox','0 0 16 16')
    })
  }
  expect(calls.isMaximized).toHaveBeenCalledTimes(1)
})
