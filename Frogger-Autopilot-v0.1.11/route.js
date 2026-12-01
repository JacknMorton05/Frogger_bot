/*
 * v0.1.11: Time-expanded river navigator.
 * Explore physically feasible hops across a 1.4 s rolling horizon. All
 * coordinates come from the screenshot; no game internals are inspected.
 * Objects do not teleport at the screen edge even though sprites respawn.
 */
(() => {
  'use strict';
  const original = FrogStrategy.chooseMove;
  const HOP = 0.19;
  const HOME_HOP = 0.12;
  const WAIT = 0.19;
  const DEPTH = 7;
  const BEAM = 28;
  const STEPS = [
    { key: 'ArrowUp', dr: -1, dc: 0 },
    { key: 'ArrowLeft', dr: 0, dc: -1 },
    { key: 'ArrowRight', dr: 0, dc: 1 },
    { key: 'ArrowDown', dr: 1, dc: 0 },
    { key: null, dr: 0, dc: 0 }
  ];
  const isRiver = row => row >= 1 && row <= 5;
  const finite = v => Number.isFinite(v) ? v : 0;
  const lanes = (vision, row) => vision.lanes?.find(l => l.row === row);
  const homeByX = (vision, x, factor = 0.285) =>
    vision.homes?.find(h => h.empty && !h.crocodile && Math.abs(h.x - x) <= vision.board.cell * factor);

  function platform(vision, row, x, t, allowObscured = false) {
    const lane = lanes(vision, row);
    if (!lane || lane.type !== 'river') return null;
    const b = vision.board;
    let best = null;
    for (const o of lane.objects || []) {
      if (o.kind !== 'log' && o.kind !== 'turtle') continue;
      if (!allowObscured && (o.stability || 0) < 2) continue;
      // A newly observed object may already be moving at the lane's known
      // speed, but do not guess zero just because per-object motion is new.
      const v = Math.abs(finite(o.velocity)) > 14 ? o.velocity : finite(lane.flowVelocity);
      const left = o.left + v * t, right = o.right + v * t;
      const padding = b.cell * (o.kind === 'turtle' ? 0.19 : 0.20);
      const margin = Math.min(x - left, right - x) - padding;
      const bridge = allowObscured && o.frogBridge &&
        x >= left - b.cell * 0.06 && x <= right + b.cell * 0.06;
      if (margin < 0 && !bridge) continue;
      if (x < b.left + b.cell * 0.28 || x > b.right - b.cell * 0.28) continue;
      let deadline = Infinity;
      if (v > 12) deadline = (b.right - b.cell * 0.55 - x) / v;
      else if (v < -12) deadline = (x - (b.left + b.cell * 0.55)) / -v;
      // If the object itself ends before the screen edge, only its physical
      // visible interval may support the frog. Never wrap the frog with it.
      const candidate = { o, v, margin: Math.max(0, margin), deadline: Math.max(0, deadline) };
      if (!best || candidate.margin > best.margin) best = candidate;
    }
    return best;
  }

  function rootSupport(vision) {
    const f=vision.frog, b=vision.board;
    if (!isRiver(f.row)) return {v:0,margin:b.cell,deadline:Infinity};
    const observed=platform(vision,f.row,f.x,0,true);
    if (observed) return observed;
    // A frog sprite can hide the trailing piece of a narrow log or turtle.
    // Infer ONLY the current occupied platform from an observed live frog and
    // a measured lane flow. Never extend this inference to future landings.
    const lane=lanes(vision,f.row), v=finite(lane?.flowVelocity);
    if (!lane || Math.abs(v)<18 || f.confidence < 0.62) return null;
    const relevant=(lane.objects||[]).filter(o=>o.kind==='log'||o.kind==='turtle');
    const nearest=relevant.reduce((d,o)=>Math.min(d,Math.max(o.left-f.x,f.x-o.right,0)),Infinity);
    // Edge-clipped sprites can be outside the board image; if no matching
    // visible object remains, the living frog is the only support evidence.
    if (nearest > b.cell*1.0 && relevant.length>0 && f.x > b.left+b.cell &&
        f.x < b.right-b.cell) return null;
    const edge=v>0?b.right-b.cell*.55:b.left+b.cell*.55;
    return {v,margin:b.cell*.22,deadline:Math.max(0,(edge-f.x)/v),inferred:true};
  }

  function safeState(vision, row, x, t, opts = {}) {
    const b = vision.board;
    if (x < b.left + b.cell * 0.27 || x > b.right - b.cell * 0.27) return null;
    if (row === 6) return { v: 0, margin: b.cell, deadline: Infinity };
    if (row === 0) {
      const home = homeByX(vision, x);
      return home ? { v: 0, margin: b.cell, deadline: Infinity, home } : null;
    }
    if (!isRiver(row)) return null;
    const p = platform(vision, row, x, t, !!opts.current);
    if (!p) return null;
    if (p.margin < b.cell * (opts.emergency ? 0.01 : 0.065)) return null;
    // A platform that sweeps the player off the board before the next hop can
    // be issued is not safe. One special case: the top log can be exited at
    // once into a precisely aligned home, even near an edge.
    const hasImmediateHome = row === 1 && vision.homes?.some(h => h.empty && !h.crocodile &&
      Math.abs(h.x - x) <= b.cell * 0.24 && Math.abs(h.x - (x + p.v * HOME_HOP)) <= b.cell * 0.29);
    const minimum = hasImmediateHome ? 0.17 : (opts.emergency ? 0.16 : 0.31);
    if (p.deadline < minimum) return null;
    return p;
  }

  function homePriority(home, frog, board, context) {
    // Leftmost and second-left are harder. Give them a real objective bonus,
    // but not enough to outweigh a reachable open home when the left path is
    // physically blocked. Loyalty is deliberately weak on the upper river.
    const leftBonus = home.index === 0 ? 20 : home.index === 1 ? 9 : 0;
    const loyalty = context.targetHomeIndex === home.index ? (frog.row >= 4 ? 4 : 1) : 0;
    return leftBonus + loyalty + (home.bonusFly ? 1 : 0);
  }

  function medianLaunchReady(vision, x) {
    const first=safeState(vision,5,x,HOP);
    if(!first)return false;
    const b=vision.board;
    const v=first.v;
    // Require an onward log transfer, not just one visible turtle. The
    // median is free of traffic and provides a safe place to wait for it.
    for(const delay of [0.18,0.33,0.49]) {
      const drift=x+v*delay;
      if(!safeState(vision,5,drift,HOP+delay))continue;
      const landingT=HOP+delay+HOP;
      for(const shift of [0,-b.cell,b.cell]) {
        if(shift && !safeState(vision,5,drift+shift,HOP+delay))continue;
        if(safeState(vision,4,drift+shift+v*HOP,landingT))return true;
      }
    }
    return false;
  }

  function routeForHome(vision, home, context) {
    const b = vision.board, frog = vision.frog;
    const initial = frog.row===6 ? safeState(vision,6,frog.x,0) : rootSupport(vision);
    if (!initial) return null;
    let frontier = [{ row:frog.row, x:frog.x, t:0, score:0, first:null, last:null, margin:b.cell, deadline:initial.deadline }];
    let best = null;
    const targetX = home.x;
    const startDistance = Math.abs(targetX - frog.x) / b.cell;
    for (let depth = 0; depth < DEPTH; depth++) {
      let next = [];
      for (const node of frontier) {
        if (node.row === 0) { next.push(node); continue; }
        const support = isRiver(node.row) ? (depth===0 ? rootSupport(vision) : platform(vision,node.row,node.x,node.t,true)) : null;
        const v = support?.v || (isRiver(node.row) ? finite(lanes(vision,node.row)?.flowVelocity) : 0);
        for (const act of STEPS) {
          const row = node.row + act.dr;
          if (row < 0 || row > 6) continue;
          if (act.key==='ArrowDown') {
            // Retreat is an emergency maneuver, never a normal shortcut. It
            // is better to move onto a verified lower platform than die at a
            // log boundary when both Up and inward hops are blocked.
            if (!isRiver(node.row) || (support?.deadline ?? Infinity)>0.83) continue;
          }
          // Avoid sideways oscillation. We can replan after each real hop.
          if ((node.last === 'ArrowLeft' && act.key === 'ArrowRight') ||
              (node.last === 'ArrowRight' && act.key === 'ArrowLeft')) continue;
          const dt = row === 0 ? HOME_HOP : act.key === null ? WAIT : HOP;
          // A home is hit according to the frog's position when the input is
          // issued, not merely where a moving log might carry it later.
          if (row === 0 && (node.row !== 1 ||
              Math.abs(node.x - home.x) > b.cell * 0.255)) continue;
          // Entering water from the median without a viable log transfer is
          // a known death pattern. Stage/wait instead of boarding a doomed
          // turtle group and being carried into the left wall.
          if (depth === 0 && node.row === 6 && act.key === 'ArrowUp' &&
              !medianLaunchReady(vision,node.x)) continue;
          const t = node.t + dt;
          const x = node.x + v * dt + act.dc * b.cell;
          if (row === 0 && Math.abs(x-home.x) > b.cell * 0.29) continue;
          const state = safeState(vision,row,x,t,{current:false,
            emergency: depth === 0 && support?.deadline < 0.55});
          if (!state || (row===0 && state.home.index!==home.index)) continue;
          // During a wait on a moving platform, the frog must not be carried
          // into a dead end while the planner is awaiting its next decision.
          if (act.key === null && isRiver(row) && state.deadline < 0.88) continue;
          // A downward escape is intentionally omitted; it generally walks
          // the frog back toward water and prolongs exposure to hazards.
          const progress = node.row - row;
          const oldDist = Math.abs(node.x-targetX) / b.cell;
          const newDist = Math.abs(x-targetX) / b.cell;
          let reward = progress * 12 + (oldDist-newDist) * (row<=2 ? 4.2 : 1.75);
          if (act.key === null) reward -= 4;
          if (act.dc) reward -= 1.8;
          if (act.key === 'ArrowDown') reward -= 36;
          if (row === 0) reward += 240;
          if (row === 6) {
            // The median is safe. For far-left objectives, stage at columns
            // 2-5, not column 0 where left-moving turtles immediately exit.
            const staging = home.index<=1 ? b.xCenters[3] : b.xCenters[Math.max(3,Math.min(9,home.col))];
            reward += (Math.abs(staging-node.x)-Math.abs(staging-x))/b.cell * 3;
            if (x < b.xCenters[1] || x > b.xCenters[11]) reward -= 6;
          }
          if (isRiver(row)) {
            reward += Math.min(state.margin / b.cell,1.4)*2.4;
            reward += Math.min(state.deadline,2)*1.2;
            if (state.deadline < 0.95) reward -= (0.95-state.deadline)*25;
            const edgeDistance = Math.min(x-b.left,b.right-x)/b.cell;
            if (edgeDistance < 1.35) reward -= (1.35-edgeDistance)*10;
          }
          const first = node.first || {key:act.key,row,x,deadline:state.deadline};
          next.push({row,x,t,first,last:act.key,margin:state.margin,deadline:state.deadline,
            score:node.score + reward});
        }
      }
      if (!next.length) break;
      // Beam search across all positions/time states, keeping distinct row
      // and half-cell intervals to prevent one long log dominating the beam.
      const unique = new Map();
      for (const n of next.sort((a,b)=>b.score-a.score)) {
        const key = n.row+':'+Math.round(n.x/(b.cell*0.40))+':'+(n.first?.key||'wait');
        if (!unique.has(key)) unique.set(key,n);
      }
      frontier = [...unique.values()].sort((a,b)=>b.score-a.score).slice(0,BEAM);
      for (const n of frontier) {
        const xDist = Math.abs(n.x-targetX)/b.cell;
        let finish = n.score + (frog.row-n.row)*2 - xDist*(n.row<=2?5.2:2.1);
        // Reward demonstrably complete routes. Non-complete branches are
        // worthwhile only when they leave support and an edge buffer.
        if (n.row===0) finish += 240;
        else if (isRiver(n.row)) finish += Math.min(n.deadline,1.6)*1.4;
        if (n.row===1 && xDist>3) finish -= 15;
        if (best===null || finish>best.finish) best={node:n,finish};
      }
      // Completed crossings always dominate incomplete routes when feasible.
      if (frontier.some(n=>n.row===0)) break;
    }
    if (!best?.node?.first) return null;
    let {first} = best.node;
    if (!first.key && isRiver(frog.row) && initial.deadline < 1.15) return null;
    const attainable = best.node.row === 0;
    // Don't over-prioritize the unreachable far left: the selected home is
    // merely a candidate. Alternative empty homes compete every new frame.
    let priority = homePriority(home,frog,b,context);
    if (!attainable && startDistance>4 && frog.row<=3) priority -= (startDistance-4)*3;
    return {home,first,score:best.finish+priority,attainable,depth:DEPTH,
      safety: initial.deadline};
  }

  function choose(vision, context={}) {
    const frog=vision?.frog,b=vision?.board;
    if (!frog || !b || ![1,2,3,4,5,6].includes(frog.row)) return null;
    if (frog.confidence < 0.57 || vision.confidence < 0.65) return {
      key:null,confidence:0,reason:'River route paused: insufficient visual confidence.'};
    const homes=(vision.homes||[]).filter(h=>h.empty&&!h.crocodile);
    if (!homes.length) return {key:null,confidence:0.87,reason:'All homes appear filled or unsafe.'};
    const current = isRiver(frog.row) ? rootSupport(vision) : null;
    const deadline = current?.deadline ?? Infinity;
    // The final hop is only issued when the current pixel position AND the
    // projected arrival are centered in the same unoccupied bay.
    if (frog.row===1 && current) {
      const hit=homes.find(h=>Math.abs(frog.x-h.x)<=b.cell*.255 &&
        Math.abs(frog.x + current.v*HOME_HOP-h.x)<=b.cell*.29);
      if (hit) return {key:'ArrowUp',confidence:.96,targetHome:hit.index+1,
        destination:{row:0,col:hit.col,x:hit.x,y:b.yCenters[0]},
        reason:`Centered on home ${hit.index+1}; entering immediately.`};
    }
    // Far-left homes need early staging. A seven-hop view cannot represent
    // crossing the whole board sideways AND climbing all six river rows, so
    // perform long horizontal adjustments here on the safe median instead.
    // Staging at column 3 is much safer than boarding left-flow turtles at
    // the wall. Only do this while the difficult bay is genuinely open.
    if (frog.row === 6) {
      const target = homes.find(h=>h.index===0) || homes.find(h=>h.index===1);
      if (target) {
        const stage = target.index===0 ? 3 : 5;
        if (frog.col > stage+1 || frog.col < stage-1) {
          const direction=frog.col > stage+1 ? -1 : 1;
          const x=frog.x+direction*b.cell;
          if(x>=b.left+b.cell*.29 && x<=b.right-b.cell*.29) {
            return {key:direction<0?'ArrowLeft':'ArrowRight',confidence:.96,
              targetHome:target.index+1,
              reason:`Staging for difficult left home ${target.index+1} on safe median.`,
              destination:{row:6,x,col:frog.col+direction,y:b.yCenters[6]}};
          }
        }
      }
    }
        const candidateHomes=homes; // Compare all five, not only the committed one.
    let routes=candidateHomes.map(h=>routeForHome(vision,h,context)).filter(Boolean);
    routes.sort((a,b)=>b.score-a.score);
    let winner=routes[0];
    if (!winner) {
      // If the frog is visibly alive, an occluded platform must not make the
      // bot accept death by waiting. Prefer a fully verified exit to another
      // platform; if unavailable, attempt an inward hop on the current one.
      if (isRiver(frog.row) && current && deadline < 1.24) {
        const inward = current.v >= 0 ? -1 : 1;
        const options=[
          {key:'ArrowUp',dr:-1,dc:0},
          {key:inward<0?'ArrowLeft':'ArrowRight',dr:0,dc:inward},
          {key:'ArrowDown',dr:1,dc:0}
        ];
        for(const a of options) {
          const row=frog.row+a.dr;
          if(row<0||row>6)continue;
          const x=frog.x+current.v*HOP+a.dc*b.cell;
          const target=safeState(vision,row,x,HOP,{emergency:true});
          if (!target || (a.dc!==0 && target.deadline<=deadline+0.12)) continue;
          return {key:a.key,confidence:.77,
            targetHome:context.targetHomeIndex!=null?context.targetHomeIndex+1:null,
            reason:`Emergency ${a.key}: ${deadline.toFixed(2)}s to river edge.`,
            destination:{row,x,col:Math.round((x-b.xCenters[0])/b.cell),y:b.yCenters[row]}};
        }
      }
      return {key:null,confidence:.74,reason: isRiver(frog.row) ?
        'No verified river exit even with emergency retreat; risk of edge death.' :
        'Waiting on median for a verified river entry.'};
    }
    const {key,row,x}=winner.first;
    if (!key) return {key:null,confidence:.86,targetHome:winner.home.index+1,
      reason:`Waiting with ${(deadline===Infinity?'ample':deadline.toFixed(1)+'s')} edge buffer; route to home ${winner.home.index+1}.`};
    return {key,confidence:.90,targetHome:winner.home.index+1,
      reason:`${winner.attainable?'Complete':'Advancing'} ${DEPTH}-step route to home ${winner.home.index+1}; edge buffer ${Number.isFinite(winner.first.deadline)?winner.first.deadline.toFixed(1)+'s':'safe'}.`,
      destination:{row,col:Math.max(0,Math.min(12,Math.round((x-b.xCenters[0])/b.cell))),x,y:b.yCenters[row]}};
  }

  FrogStrategy.chooseMove = function(vision, context={}) {
    const decision=choose(vision,context);
    return decision || original(vision,context);
  };
  globalThis.FrogRoute = {choose,platform,rootSupport,safeState,medianLaunchReady,routeForHome};
})();
