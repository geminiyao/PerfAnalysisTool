import { useMemo } from 'react';
import { Table } from 'antd';
import type { StackNode } from './capture-diff-tree';

export interface Difference {
  name: string;
  unit: string;
  a: number | null;
  b: number | null;
  preference: 'higher' | 'lower' | 'context';
}

const number = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 3});
const value = (n: number | null) => n == null ? '—' : number.format(n);
type Values = Pick<Difference,'a'|'b'>;
const delta = (r: Values) => r.a == null || r.b == null ? null : r.b - r.a;
const magnitude = (r: Values) => Math.abs(delta(r) ?? 0);
function deltaText(row: Values & {unit:string}) {
  const d = delta(row);
  if (d == null) return '—';
  const unit = row.unit === '%' ? 'pp' : row.unit;
  if (d !== 0 && Math.abs(d) < 0.0005) return d.toExponential(1) + ' ' + unit;
  return (d > 0 ? '+' : '') + number.format(d) + ' ' + unit;
}

function BalanceBar({row, scale}: {row: Difference; scale: number}) {
  const change = delta(row);
  if (change == null) return <span className="balance-missing">缺少数据</span>;
  const advantage = row.preference === 'lower' ? -change : change;
  const side = advantage === 0 ? 'equal' : advantage < 0 ? 'a' : 'b';
  const label = side === 'equal' ? '持平' : side.toUpperCase() + (row.preference === 'context' ? ' 数值较高' : ' 较优');
  const relative = scale > 0 ? Math.abs(change) / scale : 0;
  return <div className="balance-cell" data-side={side} data-context={row.preference === 'context'}>
    <span className="balance-track" aria-hidden="true">
      {change !== 0 && <i style={{width: (50 * relative) + '%'}}/>}
    </span>
    <span className="balance-label">{label}</span>
  </div>;
}

export function MetricDifferences({rows, modules = false}: {rows: Difference[]; modules?: boolean}) {
  const maxDelta = Math.max(0, ...rows.map(magnitude));
  return <div className="balance-table">
    <p>{modules ? '同一线程内按帧均 Self 比较，工作耗时较低的一侧占优。条长按本表最大的毫秒差缩放，等待仅展示哪侧更多。'
      : '左侧为 A，右侧为 B。帧耗时、卡顿率越低越好，FPS 越高越好。条长为两侧差值占较大值的比例，灰条只表示数值高低。'}</p>
    <Table<Difference> size="small" rowKey="name" dataSource={rows} pagination={false} scroll={{x:660}} columns={[
      {title:modules?'模块':'指标',dataIndex:'name',render:(name:string,r)=><><span>{name}</span>
        {!name.endsWith(r.unit) && <small className="balance-unit"> {r.unit}</small>}</>},
      ...(['a','b'] as const).map(key=>({title:key==='a'?'基线 A':'对照 B',align:'right' as const,render:(_:unknown,r:Difference)=>value(r[key])})),
      {title:'Δ B − A',align:'right',sorter:(x,y)=>magnitude(x)-magnitude(y),
        defaultSortOrder:modules?'descend':undefined,render:(_,r)=>deltaText(r)},
      {title:<span className="balance-title">← A <span>0</span> B →</span>,width:'36%',
        render:(_,r)=><BalanceBar row={r} scale={modules?maxDelta:Math.max(Math.abs(r.a??0),Math.abs(r.b??0))}/>},
    ]}/>
  </div>;
}

interface StackRow extends Values {
  id: number;
  depth: number;
  name: string;
  unit: string;
  path: string;
  match: boolean;
  children?: StackRow[];
}

function createRows(root: StackNode, measure: number, term: string) {
  const expanded: number[] = [];
  function matches(node: StackNode) {
    if (!term) return false;
    if (!term.includes('›')) return node.name.toLowerCase().includes(term);
    const at = node.path.toLowerCase().lastIndexOf(term);
    return at >= 0 && at + term.length > node.path.length - node.name.length;
  }
  function visit(node: StackNode, belowMatch: boolean, depth: number): StackRow | undefined {
    const hit = matches(node);
    const children: StackRow[] = [];
    for (const child of node.children.values()) {
      const row = visit(child, belowMatch || hit, depth+1);
      if (row) children.push(row);
    }
    if (term && !hit && !belowMatch && !children.length) return;
    if (children.length && (node.parent === root || (term && !belowMatch && !hit))) expanded.push(node.id);
    return {
      id:node.id, depth, name:node.name, path:node.path, unit:'ms/帧', match:hit,
      a:root.seenA ? (measure===1 ? node.selfA : node.a) : null,
      b:root.seenB ? (measure===1 ? node.selfB : node.b) : null,
      children: children.length ? children : undefined,
    };
  }
  const rows: StackRow[] = [];
  for (const top of root.children.values()) {
    const row = visit(top,false,0);
    if (row) rows.push(row);
  }
  return {rows,expanded};
}

export function StackDifferences({root, measure, query}: {root: StackNode; measure: number; query: string}) {
  const term = query.trim().toLowerCase().replace(/\s*›\s*/g, ' › ');
  const {rows,expanded} = useMemo(()=>createRows(root,measure,term),[root,measure,term]);
  return <Table<StackRow> key={term} className="capture-stack-tree" size="small" rowKey="id"
    dataSource={rows} virtual pagination={false} scroll={{x:920,y:470}}
    rowClassName={row=>row.depth===0?'stack-root':''}
    locale={{emptyText:term?'没有匹配的调用路径':'该线程没有调用路径'}}
    expandable={{defaultExpandedRowKeys:expanded,indentSize:0,expandRowByClick:true,
      expandIcon:({expanded:open,expandable,record,onExpand})=><>
        <span aria-hidden="true" className="stack-indent" style={{width:'min('+record.depth*12+'px, 48%)'}}/>
        {expandable ?
        <button className="stack-toggle" type="button" aria-label={(open?'收起 ':'展开 ')+record.name} aria-expanded={open}
          onClick={e=>{e.stopPropagation();onExpand(record,e);}}>{open?'▾':'▸'}</button> : <span className="stack-leaf" aria-hidden="true">·</span>}</>,
    }}
    columns={[
      {title:'调用栈 / marker',dataIndex:'name',render:(name:string,r)=>
        <span className={'stack-marker'+(r.match?' stack-hit':'')} title={r.path}>{name}</span>},
      ...(['a','b'] as const).map(key=>({title:key==='a'?'基线 A':'对照 B',width:96,align:'right' as const,
        sorter:(x:StackRow,y:StackRow)=>(x[key]??-1)-(y[key]??-1),render:(_:unknown,r:StackRow)=>value(r[key])})),
      {title:'Δ B − A',width:154,align:'right',defaultSortOrder:'descend',sorter:(x,y)=>magnitude(x)-magnitude(y),render:(_,r)=>deltaText(r)},
    ]}/>;
}
