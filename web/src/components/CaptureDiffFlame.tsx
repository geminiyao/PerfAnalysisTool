import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { layoutFlame, type StackNode, type WidthBasis } from './capture-diff-tree';
import './CaptureDiffFlame.css';

const rowHeight = 21;
const maxScale = 32;
const ms = (value: number, digits=3) => value !== 0 && Math.abs(value) < 0.5 * 10 ** -digits
  ? value.toExponential(1) : value.toFixed(digits);
const signed = (value: number, digits=3) => (value > 0 ? '+' : '') + ms(value,digits);

function differenceColor(node: StackNode) {
  const ratio = (node.b - node.a) / (Math.max(node.a, node.b) || 1);
  const intensity = Math.abs(ratio);
  if (intensity < 0.02) return { backgroundColor: '#ededed', color: '#172332' };
  const target = ratio > 0 ? [214, 39, 40] : [31, 119, 180];
  const rgb = target.map(c => Math.round(238 + (c - 238) * intensity)).join(',');
  return { backgroundColor: 'rgb(' + rgb + ')', color: intensity > 0.72 ? '#fff' : '#121920' };
}

interface Hover { node: StackNode; x: number; y: number }

function TimingTable({node}: {node: StackNode}) {
  function row(label: string, a: number, b: number, available = true) {
    return <tr><th scope="row">{label}</th><td>{available ? ms(a) : '—'}</td><td>{available ? ms(b) : '—'}</td>
      <td className={b > a ? 'cdf-up' : b < a ? 'cdf-down' : undefined}>{available ? signed(b-a) : '—'}</td></tr>;
  }
  return <table className="cdf-timing"><caption>帧均耗时（ms/帧）</caption>
    <thead><tr><th></th><th scope="col">基线 A</th><th scope="col">对照 B</th><th scope="col">Δ B − A</th></tr></thead>
    <tbody>{row('Total',node.a,node.b)}{row('Self',node.selfA,node.selfB,!!node.parent)}</tbody>
  </table>;
}

function StackTip({node, x, y}: Hover) {
  const width = Math.min(400, window.innerWidth - 20);
  const left = Math.max(10, Math.min(x + 12, window.innerWidth - width - 10));
  const above = y > window.innerHeight / 2;
  const status = !node.seenA ? '仅 B 出现' : !node.seenB ? '仅 A 出现' : '';
  return createPortal(<div role="tooltip" className="cdf-tip" style={{
    width, left, ...(above ? {bottom: window.innerHeight - y + 10} : {top: y + 10}),
  }}>
    <strong>{node.name}</strong>{status && <span className="cdf-status">{status}</span>}
    {node.parent && <div className="cdf-tip-path">{node.path}</div>}
    <TimingTable node={node}/>
  </div>, document.body);
}

export default function CaptureDiffFlame({root}: {root: StackNode}) {
  const [focus, setFocus] = useState(root);
  const [basis, setBasis] = useState<WidthBasis>('mean');
  const [query, setQuery] = useState('');
  const [hover, setHover] = useState<Hover>();
  const [width, setWidth] = useState(0);
  const [scale, setScale] = useState(1);
  const [leftEdge, setLeftEdge] = useState(0);
  const [grabbing, setGrabbing] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const fit = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const wheelAnchor = useRef<{fraction: number; clientX: number; bottom: number}>();
  useLayoutEffect(() => {
    const el = fit.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [root]);
  useLayoutEffect(() => {
    const plot = canvas.current;
    const scroller = viewport.current;
    if (!plot || !scroller) return;
    let press: {id: number; x: number; y: number; left: number; top: number} | undefined;
    let dragged = false;

    const finish = () => {
      if (!press) return;
      const {id} = press;
      press = undefined;
      if (plot.hasPointerCapture(id)) plot.releasePointerCapture(id);
      setGrabbing(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', finish);
    };
    const end = (e: PointerEvent) => { if (press?.id === e.pointerId) finish(); };
    const move = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      if (!(e.buttons & 1)) { finish(); return; }
      const dx = e.clientX - press.x, dy = e.clientY - press.y;
      if (!dragged) {
        if (Math.hypot(dx,dy) < 4) return;
        dragged = true;
        // Capture on the stable plot only after a drag. A normal click still targets its marker.
        plot.setPointerCapture(e.pointerId);
      }
      scroller.scrollLeft = press.left - dx;
      scroller.scrollTop = press.top - dy;
    };
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || press) return;
      dragged = false;
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      press = {id:e.pointerId, x:e.clientX, y:e.clientY, left:scroller.scrollLeft, top:scroller.scrollTop};
      setGrabbing(true);
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      window.addEventListener('blur', finish);
    };
    const suppressDragClick = (e: MouseEvent) => {
      if (dragged && e.detail > 0) { e.preventDefault(); e.stopPropagation(); }
    };
    plot.addEventListener('pointerdown', down);
    plot.addEventListener('lostpointercapture', end);
    plot.addEventListener('click', suppressDragClick, true);
    plot.addEventListener('dblclick', suppressDragClick, true);
    return () => {
      finish();
      plot.removeEventListener('pointerdown', down);
      plot.removeEventListener('lostpointercapture', end);
      plot.removeEventListener('click', suppressDragClick, true);
      plot.removeEventListener('dblclick', suppressDragClick, true);
    };
  }, [root]);
  const chartWidth = width * scale;
  const layout = useMemo(() => layoutFlame(focus,basis,chartWidth), [focus,basis,chartWidth]);
  useLayoutEffect(() => {
    const el = viewport.current;
    const plot = canvas.current;
    if (!el || !plot) return;
    const anchor = wheelAnchor.current;
    if (anchor) {
      const rect = plot.getBoundingClientRect();
      el.scrollLeft += rect.left + anchor.fraction * rect.width - anchor.clientX;
      // Newly visible descendants can add rows above the point under the pointer.
      el.scrollTop += rect.bottom - anchor.bottom;
      wheelAnchor.current = undefined;
    } else {
      el.scrollTop = el.scrollHeight;
    }
    setLeftEdge(el.scrollLeft);
  }, [layout]);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.cancelable || e.altKey || e.shiftKey || e.ctrlKey || e.metaKey ||
          !e.deltaY || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      const plot = canvas.current;
      if (!plot || !plot.clientWidth) return;
      // At the fitted width, scrolling down can continue through the report.
      if (scale === 1 && e.deltaY > 0) return;
      e.preventDefault();
      if (scale === maxScale && e.deltaY < 0) return;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const step = Math.max(-320, Math.min(320, e.deltaY * unit));
      const rect = plot.getBoundingClientRect();
      wheelAnchor.current = {
        fraction: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
        clientX: e.clientX, bottom: rect.bottom,
      };
      setHover(undefined);
      setScale(current => Math.max(1, Math.min(maxScale, current * Math.exp(-step / 480))));
    };
    el.addEventListener('wheel',onWheel,{passive:false});
    return () => el.removeEventListener('wheel',onWheel);
  }, [root,scale]);
  function zoom(node: StackNode) {
    setHover(undefined);
    wheelAnchor.current = undefined;
    setScale(1);
    if (viewport.current) viewport.current.scrollLeft = 0;
    setLeftEdge(0);
    setFocus(node);
  }
  const crumbs: StackNode[] = [];
  for (let n: StackNode | undefined = focus; n; n = n.parent) crumbs.unshift(n);
  const term = query.trim().toLowerCase();
  const inspected = hover?.node ?? focus;
  const blocks = useMemo(() => layout.frames.filter(f => f.left + f.width > leftEdge && f.left < leftEdge + width)
    .map(({node, left, width: w, depth}) => {
    const insetLeft = Math.max(0,leftEdge-left);
    const insetRight = Math.max(0,left+w-leftEdge-width);
    const visibleWidth = w - insetLeft - insetRight;
    const matches = node.name.toLowerCase().includes(term);
    const pair = ms(node.a,2) + ' → ' + ms(node.b,2);
    const change = 'Δ ' + signed(node.b-node.a,2);
    // Numeric labels use an 11px monospace font. Reserve room for the marker before adding numbers.
    const pairFits = visibleWidth >= 54 + 7 * pair.length;
    const deltaFits = visibleWidth >= 54 + 7 * (change.length + (pairFits ? pair.length + 2 : 0));
    return <button type="button" key={node.id} data-marker={node.name}
      aria-label={node.name} aria-description={'帧均 Total，A '+ms(node.a)+'，B '+ms(node.b)+'，差值 '+signed(node.b-node.a)+' ms/帧'}
      className={'cdf-frame' + (term ? (matches ? ' match' : ' dim') : '')}
      style={{left, width:w, bottom:depth * rowHeight, paddingLeft:insetLeft, paddingRight:insetRight, ...differenceColor(node)}}
      onClick={() => zoom(node)}
      onPointerEnter={e => setHover({node, x:e.clientX, y:e.clientY})}
      onPointerLeave={() => setHover(undefined)}
      onFocus={e => { const box = e.currentTarget.getBoundingClientRect(); setHover({node,x:box.left + box.width/2,y:box.top}); }}
      onBlur={() => setHover(undefined)}>
      {visibleWidth > 37 && <span className="cdf-name">{node.name}</span>}
      {pairFits && <span className="cdf-frame-value cdf-frame-pair">{pair}</span>}
      {deltaFits && <span className="cdf-frame-value cdf-frame-delta">{change}</span>}
    </button>;
  }), [layout, term, leftEdge, width]);
  if (!root.seenA || !root.seenB) {
    const missing = !root.seenA && !root.seenB ? 'A 和 B' : !root.seenA ? 'A' : 'B';
    return <p className="cdf-empty">{missing} 缺少该线程的调用栈，无法计算差分。</p>;
  }
  return <div className="cdf" onKeyDown={e => { if (e.key === 'Escape') setHover(undefined); }}>
    <div className="cdf-tools"><label>色块宽度 <select value={basis}
      onChange={e => { setBasis(e.target.value as WidthBasis); setHover(undefined); }}>
      <option value="mean">A、B 平均 Total</option><option value="a">基线 A Total</option><option value="b">对照 B Total</option>
    </select></label>
      <input type="search" aria-label="高亮 marker" placeholder="搜索 marker 高亮" value={query} onChange={e=>setQuery(e.target.value)} />
      <div className="cdf-legend"><span>B 耗时减少</span><i aria-hidden="true"/><span>B 耗时增加</span></div>
    </div>
    <div className="cdf-navigation"><nav aria-label="火焰图调用路径">{crumbs.map((n,i) =>
      <span key={n.id}>{i > 0 && ' › '}<button type="button" onClick={() => zoom(n)} disabled={n===focus}>{n.name}</button></span>
    )}</nav><span className="cdf-value-key">Total · A → B（ms/帧）</span>
      <span className="cdf-scale" aria-label="横向缩放倍率">{Number(scale.toFixed(2))}×</span>
      <button type="button" className="cdf-reset" disabled={focus===root && scale===1} onClick={()=>zoom(root)}>全图</button></div>
    <div className="cdf-viewport" ref={viewport} onScroll={e => {setLeftEdge(e.currentTarget.scrollLeft);setHover(undefined);}} onDoubleClick={e => {
      if (e.target === e.currentTarget || e.target === canvas.current || e.target === fit.current) zoom(root);
    }}>
      <div ref={fit}><div ref={canvas} className={'cdf-canvas'+(grabbing?' grabbing':'')} style={{width:chartWidth || '100%',height:Math.max(156,(layout.maxDepth+1)*rowHeight)}}>
        {blocks}{width > 0 && !blocks.length && <p className="cdf-empty">当前路径在所选宽度基准下耗时为零。</p>}
      </div></div>
    </div>
    <section className="cdf-readout" aria-label="火焰图当前读数">
      <div><span>{inspected.parent ? '当前 marker' : '线程汇总'}</span>
        <strong title={inspected.path}>{inspected.name}</strong>
        {(!inspected.seenA || !inspected.seenB) && <small className="cdf-status">仅 {inspected.seenA?'A':'B'} 出现</small>}
      </div>
      <TimingTable node={inspected}/>
    </section>
    {hover && !grabbing && <StackTip {...hover}/>}
  </div>;
}
