import {it,expect} from 'vitest'
import {projectShares} from '../src/components/LifeLog/reportMath'
it('includes manual minutes, distributes rounding and flags nonexclusive projects',()=>{
  const shares=(mins,total)=>projectShares(mins.map(activeMs=>({activeMs})),total)
  expect(shares([131,74,57],262)).toEqual({overlap:false,values:[50,28.2,21.8]})
  expect(shares([1,1,1],3).values).toEqual([33.4,33.3,33.3])
  expect(shares([80,60],100)).toEqual({overlap:true,values:[80,60]})
  expect(shares([10],40).values).toEqual([25])
})
import {linkedWork} from '../src/components/LifeLog/reportMath'
it('matches a report to live segments once and ignores stale ids',()=>{
  const items=[{taskIds:['a','b']},{taskIds:['a']}]
  const tasks=[{id:'a',segments:[{start:10,end:20}]},{id:'b',segments:[{start:15,end:30}]}]
  const snapshot={stats:{taskIntervals:tasks},body:{workItems:items}}
  expect(linkedWork(tasks,snapshot).map(t=>t.activeMs)).toEqual([20])
  expect(linkedWork([{id:'a',segments:[{start:30,end:40}]}],snapshot)).toEqual([])
})
