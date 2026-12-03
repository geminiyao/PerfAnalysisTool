import { useMemo } from 'react';
import { Table } from 'antd';
import type { CaptureReport } from '../../shared/capture-report';
import type { StackNode } from './capture-diff-tree';

export interface Difference {
  name: string;
  unit: string;
  a: number | null;
  b: number | null;
  preference: 'higher' | 'lower' | 'context';
  integer?: boolean;
}

const number = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 3});
const integerNumber = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 0});
const value = (n: number | null, integer = false) => n == null ? '—' : (integer ? integerNumber : number).format(n);
type Values = Pick<Difference,'a'|'b'>;
const delta = (r: Values) => r.a == null || r.b == null ? null : r.b - r.a;
const magnitude = (r: Values) => Math.abs(delta(r) ?? 0);
function deltaText(row: Values & {unit:string; integer?:boolean}) {
  const d = delta(row);
  if (d == null) return '—';
  const unit = row.unit === '%' ? 'pp' : row.unit;
  if (row.integer) {
    const amount = integerNumber.format(Math.abs(d));
    return (amount === '0' ? '' : d < 0 ? '−' : '+') + amount + ' ' + unit;
  }
  if (d !== 0 && Math.abs(d) < 0.0005) return d.toExponential(1) + ' ' + unit;
  return (d > 0 ? '+' : '') + number.format(d) + ' ' + unit;
}

const frameHighlights = [
  {key:'fps', label:'平均帧率', unit:'FPS'},
  {key:'mean', label:'平均帧耗时', unit:'ms'},
  {key:'peak', label:'最慢帧', unit:'ms'},
] as const;

function absoluteChange(n: number, digits: number) {
  const abs = Math.abs(n);
  const smallest = 10 ** -digits;
  return abs > 0 && abs < smallest ? '<' + smallest.toFixed(digits) : abs.toFixed(digits);
}

export function FrameComparisonHighlights({a, b}: {a: CaptureReport['metrics']; b: CaptureReport['metrics']}) {
  return <div className="frame-highlights">{frameHighlights.map(({key, label, unit}) => {
    const base = a[key] ?? null, current = b[key] ?? null;
    const change = delta({a:base, b:current});
    const scale = Math.max(base ?? 0, current ?? 0);
    const improved = change != null && (key === 'fps' ? change > 0 : change < 0);
    const tone = change == null || change === 0 ? 'neutral' : improved ? 'better' : 'worse';
    let comparison = '缺少数据';
    if (change != null) {
      const direction = key === 'fps' ? (change > 0 ? '提升' : '下降') : (change < 0 ? '缩短' : '变慢');
      comparison = change === 0 ? '持平' : direction;
      if (change !== 0 && base != null && base > 0) comparison += ' ' + absoluteChange(change / base * 100, 1) + '%';
    }
    return <article key={key} className="frame-highlight" data-tone={tone} aria-label={label}>
      <h3>{label}</h3>
      <div className="frame-highlight-result">
        <strong>{change == null ? '—' : (Math.abs(change) < .01 ? '' : change > 0 ? '+' : '−') + absoluteChange(change, 2)}
          {change != null && <small>{unit}</small>}</strong>
        <span>{comparison}</span>
      </div>
      <dl>{([['基线 A', base], ['对照 B', current]] as const).map(([role, n]) =>
        <div key={role}><dt>{role}</dt><dd>
          <i aria-hidden="true"><b style={{width:(scale > 0 && n != null ? 100 * n / scale : 0) + '%'}}/></i>
          <span>{n == null ? '—' : n.toFixed(2) + ' ' + unit}</span>
        </dd></div>
      )}</dl>
    </article>;
  })}</div>;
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
    <div className="balance-legend" role="group" aria-label="差异条图例">
      <span className="balance-key" data-tone="better">B 较优</span>
      <span className="balance-key" data-tone="worse">B 退步</span>
      <span className="balance-key">仅比较数值 · 左为 A 较高，右为 B 较高</span>
    </div>
    <p>{modules ? '按所选线程的帧均 Self 耗时比较，条长以本表最大的毫秒差为准。灰条表示哪一侧等待更久。'
      : '条长表示差值占该行较大值的比例。Draw Calls、三角形、有效帧和采集时长用灰条展示。'}</p>
    <Table<Difference> size="small" rowKey="name" dataSource={rows} pagination={false} scroll={{x:660}} columns={[
      {title:modules?'模块':'指标',dataIndex:'name',render:(name:string,r)=><><span>{name}</span>
        {!name.endsWith(r.unit) && <small className="balance-unit" title={r.integer ? '各列按原始帧均值独立四舍五入' : undefined}> {r.unit}</small>}</>},
      ...(['a','b'] as const).map(key=>({title:key==='a'?'基线 A':'对照 B',align:'right' as const,render:(_:unknown,r:Difference)=>
        <span title={r.integer && r[key] != null ? value(r[key]) + ' ' + r.unit : undefined}>{value(r[key],r.integer)}</span>})),
      {title:'Δ B − A',align:'right',sorter:(x,y)=>magnitude(x)-magnitude(y),
        defaultSortOrder:modules?'descend':undefined,render:(_,r)=><span title={r.integer ? deltaText({...r,integer:false}) : undefined}>{deltaText(r)}</span>},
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
