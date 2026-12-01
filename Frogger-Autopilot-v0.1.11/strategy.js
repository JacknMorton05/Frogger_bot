/*
 * Conservative one-hop planner. It never sends a key without a detected frog,
 * a calibrated grid and a candidate landing cell that passes the lane checks.
 */
(function () {
  'use strict';

  function wrapX(x, board) {
    const span = board.right - board.left + 1;
    while (x < board.left) x += span;
    while (x > board.right) x -= span;
    return x;
  }

  function distanceToInterval(x, interval) {
    if (x < interval.left) return interval.left - x;
    if (x > interval.right) return x - interval.right;
    return 0;
  }

  function findLane(vision, row) {
    return vision.lanes?.find(lane => lane.row === row) || null;
  }

  function platformAt(vision, row, x, timeSeconds, board, requireStable = true) {
    const lane = findLane(vision, row);
    if (!lane || lane.type !== 'river') return null;
    let best = null;
    for (const object of lane.objects) {
      if (object.kind !== 'log' && object.kind !== 'turtle') continue;
      // A frog already riding a visible turtle can mask one of the shells.
      // When boarding NEW platforms, require tracking to be established.
      if (object.kind === 'turtle' && requireStable && (object.stability < 3 || !object.safe)) continue;
      if (object.kind === 'log' && requireStable && object.stability < 3) continue;
      // The hazard sprites wrap around the board; the FROG DOES NOT.
      // Project the visible interval and never let a platform teleport through
      // the edge to support the frog from the opposite side.
      const velocity = Math.abs(object.velocity) > 15 ? object.velocity : (lane.flowVelocity || 0);
      const left = object.left + velocity * timeSeconds;
      const right = object.right + velocity * timeSeconds;
      const pad = board.cell * (object.kind === 'log' ? 0.27 : 0.24);
      const margin = Math.min(x - left, right - x) - pad;
      // A frog can cover a missing shell: allow that gap only for the CURRENT
      // platform at t=0, and only if the visual turtle group spans the frog.
      const occlusion = !requireStable && object.frogBridge &&
        x >= left - board.cell * 0.1 && x <= right + board.cell * 0.1;
      if (margin < 0 && !occlusion) continue;
      if (x < board.left + board.cell * 0.32 || x > board.right - board.cell * 0.32) continue;
      const edgeSeconds = velocity < -10 ?
        (x - board.left - board.cell * 0.67) / Math.abs(velocity) :
        velocity > 10 ? (board.right - board.cell * 0.67 - x) / velocity : Infinity;
      const result = { object, margin: Math.max(1, margin), center: (left + right) / 2,
        velocity, edgeSeconds };
      if (!best || result.margin > best.margin) best = result;
    }
    return best;
  }

  function roadSafe(vision, row, x, board, arrival = 0.18, horizon = 0.31) {
    const lane = findLane(vision, row);
    if (!lane || lane.type !== 'road') return { safe: false, margin: -Infinity, reason: 'Road lane not calibrated.' };
    // A first-frame vehicle position alone cannot reveal direction or speed.
    // Pause at the start of a new game until several distinct frames arrive.
    if (Number.isFinite(lane.samples) && lane.samples < 4) {
      return { safe: false, margin: -Infinity, reason: 'Measuring traffic before entering.' };
    }
    let minMargin = Infinity;
    const span = board.right - board.left + 1;
    const flowKnown = Math.abs(lane.flowVelocity || 0) >= 20;
    const times = [arrival * 0.6, arrival, arrival + 0.10, arrival + horizon * 0.55, arrival + horizon];
    for (const object of lane.objects || []) {
      const measured = object.velocity || 0;
      const consistentWithLane = !flowKnown ||
        (Math.sign(measured) === Math.sign(lane.flowVelocity) &&
          Math.abs(measured - lane.flowVelocity) < Math.max(65, Math.abs(lane.flowVelocity) * 0.85));
      const stable = object.stability >= 3 && Math.abs(measured) >= 18 && consistentWithLane;
      const velocity = stable ? object.velocity : 0;
      // An untracked object can move in either direction. Even a lane-level
      // flow estimate may be wrong for this particular new vehicle.
      const speedUnknown = !stable;
      for (const t of times) {
        const pred = object.center + velocity * t;
        const pos = ((pred - board.left) % span + span) % span + board.left;
        let dx = Math.abs(x - pos);
        dx = Math.min(dx, span - dx);
        const uncertainty = speedUnknown ? Math.min(board.cell * 4.4, 260 * t + 12) :
          (8 + t * 17);
        const radius = object.width / 2 + board.cell * 0.46 + uncertainty;
        const margin = dx - radius;
        minMargin = Math.min(minMargin, margin);
        if (margin <= 0) return { safe: false, margin, reason: 'Vehicle path may overlap landing.' };
      }
    }
    return { safe: true, margin: minMargin === Infinity ? board.cell * 1.1 : minMargin,
      reason: 'Traffic gap verified across landing window.' };
  }

  function cellSafety(vision, row, x, board, arrival) {
    if (row === 6 || row === 12) return { safe: true, margin: board.cell, reason: 'Safe bank / median.' };
    if (row >= 7 && row <= 11) return roadSafe(vision, row, x, board, arrival);
    if (row >= 1 && row <= 5) {
      const platform = platformAt(vision, row, x, arrival, board, true);
      const quickHomeExit = row === 1 && (vision.homes || []).some(h =>
        h.empty && !h.crocodile && Math.abs(h.x - x) < board.cell * 0.38);
      const safeTime = quickHomeExit ? 0.30 : (row === 1 ? 0.52 : 0.78);
      if (!platform || platform.edgeSeconds < safeTime || platform.margin < board.cell * 0.09)
        return { safe: false, margin: -Infinity, reason: 'River landing lacks a stable edge/time margin.' };
      return { safe: true, margin: Math.min(platform.margin, platform.edgeSeconds * board.cell * 0.7),
        reason: platform.object.kind + ' group supports landing.' };
    }
    if (row === 0) {
      const slot = vision.homes?.find(home => home.empty && !home.crocodile && Math.abs(home.x - x) < board.cell * 0.34);
      return slot ? { safe: true, margin: board.cell, reason: 'Empty home slot.' } : { safe: false, margin: -Infinity, reason: 'Home is occupied or not centered.' };
    }
    return { safe: false, margin: -Infinity, reason: 'Outside the playable grid.' };
  }

  function chooseHome(vision, frog, context = {}) {
    const open = (vision.homes || []).filter(h => h.empty && !h.crocodile);
    if (!open.length) return null;
    // Establish the difficult outer-left home objective while safely on the
    // median, before taking the moving turtle/log sequence. Do not force a
    // last-second cross-board move on the top row.
    if (frog.row === 6) {
      const hardLeft = open.find(h => h.index === 0) || open.find(h => h.index === 1);
      if (hardLeft) return hardLeft;
    }
    const committed = open.find(h => h.index === context.targetHomeIndex);
    if (committed && frog.row >= 3) return committed;
    if (committed && frog.row <= 2 &&
        Math.abs(committed.x - frog.x) < vision.board.cell * 3.6) return committed;
    const lane = findLane(vision, frog.row);
    const flow = lane?.flowVelocity || 0;
    // A home is a goal, not a commitment to ride a log off the screen.
    // A small loyalty bonus avoids oscillation; an unreachable committed goal
    // loses to a safely reachable open bay, including one with a bonus fly.
    const projectedX = frog.x + (frog.row <= 3 ? flow * 0.34 : 0);
    return open.map(home => {
      const distance = Math.abs(home.x - projectedX) / vision.board.cell;
      const loyalty = home.index === context.targetHomeIndex ? 1.2 : 0;
      const bonus = home.bonusFly ? 0.4 : 0;
      const edgePenalty = (frog.row <= 2 && flow > 25 && home.x < frog.x - vision.board.cell * 1.5) ||
        (frog.row <= 2 && flow < -25 && home.x > frog.x + vision.board.cell * 1.5) ? 1.0 : 0;
      return { home, cost: distance + edgePenalty - loyalty - bonus };
    }).sort((a,b) => a.cost - b.cost)[0].home;
  }

  // A physically grounded short-horizon search for the river. Each state
  // follows the CURRENT platform's velocity before the next 1-cell hop, then
  // tests the TARGET platform at the actual predicted arrival time. A wait
  // also causes drift, and can be deadly; it is never assumed neutral.
  function riverPlan(vision, context, home) {
    const { board, frog } = vision;
    const STEP = 0.22;
    // Actual key dispatch and game reaction occur sooner than the 0.22s
    // planning step. Predict final home alignment with a shorter flight time.
    const HOME_FLIGHT = 0.16;
    const HOME_TOLERANCE = 0.34;
    const actions = [
      { key:'ArrowUp', dr:-1, dc:0 },
      { key:'ArrowLeft', dr:0, dc:-1 },
      { key:'ArrowRight', dr:0, dc:1 },
      { key:'ArrowDown', dr:1, dc:0 },
      { key:null, dr:0, dc:0 }
    ];
    const river = r => r >= 1 && r <= 5;
    const velocityAt = (r,x,t) => {
      if (!river(r)) return 0;
      const p = platformAt(vision,r,x,t,board,false);
      const lane = findLane(vision,r);
      return p?.velocity || lane?.flowVelocity || 0;
    };
    const edgeTime = (x,v) => {
      if (Math.abs(v) < 8) return Infinity;
      const bound = v > 0 ? board.right - board.cell * 0.66 : board.left + board.cell * 0.66;
      return Math.max(0, (bound - x)/v);
    };
    const safeAt = (r,x,t,existing=false) => {
      if (x < board.left + board.cell * 0.29 || x > board.right - board.cell * 0.29) return null;
      if (r === 0) {
        const h = (vision.homes||[]).find(h => h.empty && !h.crocodile && Math.abs(h.x-x)<board.cell*HOME_TOLERANCE);
        return h ? {margin:board.cell, velocity:0} : null;
      }
      if (r === 6) return {margin:board.cell*2, velocity:0};
      if (!river(r)) return null;
      const p=platformAt(vision,r,x,t,board,!existing);
      if (!p) return null;
      const v=p.velocity;
      const predictedEdge=edgeTime(x,v);
      // Slightly wider allowance only on the top log when a home can be
      // entered on the NEXT hop. Else reject a dead-end platform.
      const hold=r===1 ? 0.29 : 0.42;
      const driftedX=x+v*hold;
      const future=platformAt(vision,r,driftedX,t+hold,board,false);
      const canExitHome=r===1 && (vision.homes||[]).some(h=>h.empty&&!h.crocodile &&
        Math.abs(h.x - (x+v*STEP)) < board.cell*0.34);
      if (!future && !canExitHome) return null;
      if (predictedEdge < (canExitHome ? 0.23 : 0.43)) return null;
      return {margin:p.margin, velocity:v, deadline:predictedEdge};
    };
    // Before transferring to the top log, ensure at least one EMPTY home is
    // reachable before that log carries us out. Otherwise a perfectly safe
    // one-hop landing becomes an inescapable dead end.
    const topHasExit = (x,t) => {
      const p=platformAt(vision,1,x,t,board,true);
      if(!p)return false;
      const v=p.velocity;
      const maxTime=Math.min(1.3,edgeTime(x,v)-0.20);
      if(maxTime<0.25)return false;
      return (vision.homes||[]).some(h=>{
        if(!h.empty||h.crocodile)return false;
        const future=x+v*Math.min(maxTime,0.6);
        const distance=Math.abs(h.x-future);
        if(distance<=board.cell*0.50)return true;
        const aligned=(h.x-x)/Math.max(1,Math.abs(v)) * Math.sign(v || 1);
        if(Math.abs(v)>15 && Math.sign(h.x-x)===Math.sign(v) &&
          aligned>0 && aligned<maxTime-0.17)return true;
        const hops=Math.max(0,Math.ceil((distance-board.cell*0.32)/board.cell));
        return hops*0.24+0.23<maxTime;
      });
    };
    // Check a transfer OFF the long center log (row 3) before boarding it.
    // Otherwise a seemingly safe row-3 landing can drift to the wall while
    // row 2's turtle groups remain unreachable.
    const middleHasExit = (x, t) => {
      const p = platformAt(vision, 3, x, t, board, true);
      if (!p) return false;
      const speed = p.velocity || findLane(vision, 3)?.flowVelocity || 0;
      const dtOptions = [0.22, 0.42, 0.65, 0.88];
      for (const dt of dtOptions) {
        const drift = x + speed * dt;
        if (edgeTime(drift, speed) < 0.35) continue;
        for (const shift of [0, -board.cell, board.cell]) {
          if (shift !== 0 && !platformAt(vision, 3,
              x + speed * (dt * 0.6) + shift, t + dt * 0.6, board, false)) continue;
          const top = platformAt(vision, 2, drift + shift, t + dt, board, true);
          if (top && top.margin > board.cell * 0.11 && top.edgeSeconds > 0.38) return true;
        }
      }
      return false;
    };
    const rootPlatform=platformAt(vision,frog.row,frog.x,0,board,false);
    const rootV=rootPlatform?.velocity || findLane(vision,frog.row)?.flowVelocity || 0;
    const rootEdge=edgeTime(frog.x,rootV);
    // Finish an available home immediately. A search that rewards several
    // intermediate hops could otherwise choose to coast when the frog is
    // already centered for a safe home landing.
    if (frog.row === 1) {
      const landingX = frog.x + rootV * HOME_FLIGHT;
      const openBay = (vision.homes || []).find(h => h.empty && !h.crocodile &&
        Math.abs(h.x - landingX) < board.cell * HOME_TOLERANCE &&
        Math.abs(h.x - frog.x) < board.cell * 0.87);
      if (openBay) return {key:'ArrowUp',confidence:0.95,
        reason:`Immediately enter available home ${openBay.index+1}${openBay.bonusFly?' (bonus fly)':''}.`,
        targetHome:openBay.index+1,
        destination:{row:0,col:openBay.col,x:landingX,y:board.yCenters[0]}};
    }
    const danger=rootEdge<1.65 || !rootPlatform ||
      Math.min(frog.x-board.left,board.right-frog.x) < board.cell*1.5;
    const firstKeys=new Set();
    const candidates=[];
    const expand=(node,depth) => {
      if (depth===3 || node.row===0) return node;
      const choices=[];
      for (const action of actions) {
        const r=node.row+action.dr;
        if (r<0||r>6) continue;
        if (action.key==='ArrowDown') {
          // A downward escape is permissible only if the current platform
          // will soon exit the screen, AND the landing is demonstrably safe.
          if (node.row===5 || edgeTime(node.x,velocityAt(node.row,node.x,node.t))>0.65) continue;
        }
        const v=velocityAt(node.row,node.x,node.t);
        const hopTime = r === 0 ? HOME_FLIGHT : STEP;
        const t=node.t+hopTime;
        const x=node.x+v*hopTime+action.dc*board.cell;
        const target=safeAt(r,x,t,r===node.row);
        if (!target) continue;
        if (r===1 && node.row===2 && !topHasExit(x,t)) continue;
        if (r===3 && node.row===4 && !middleHasExit(x,t)) continue;
        if (action.key===null) {
          // Waiting on a log can kill; require ~one second of spare edge time
          // after the wait, not just a safe pixel at this instant.
          if (edgeTime(node.x,v) < 1.30 || edgeTime(x,v)<1.00) continue;
        }
        if (depth===0 && action.key===null && danger) continue;
        // Prevent zig-zags that squander limited platform time.
        if ((node.last==='ArrowLeft' && action.key==='ArrowRight') ||
            (node.last==='ArrowRight' && action.key==='ArrowLeft')) continue;
        let reward=action.key==='ArrowUp'? 13 : action.key===null? -2 : action.key==='ArrowDown'? -22 : -1.5;
        if (r===0) reward+=115;
        const goalX=home?.x ?? board.xCenters[6];
        const priorDistance=Math.abs(goalX-node.x)/board.cell;
        const newDistance=Math.abs(goalX-x)/board.cell;
        reward+=(priorDistance-newDistance) * (r<=2?4.8:2.3);
        reward+=Math.min(3,Math.max(0,target.margin)/board.cell)*1.8;
        if (river(r)) {
          const v2=target.velocity || velocityAt(r,x,t);
          const e=edgeTime(x,v2);
          // Explicit deadline penalty: NEVER prefer an endpoint that will
          // drift out of bounds before a follow-up hop can complete.
          reward+=Math.min(e,2)*2.4;
          if (e<1.15) reward-= (1.15-e)*32;
          if (r===1 && home && Math.abs(x-home.x)>board.cell*2.6) reward-=7;
        }
        if (action.key==='ArrowDown') reward-=10;
        choices.push({row:r,x,t,last:action.key,first:node.first || action,
          score:node.score+reward,depth:depth+1,prev:node});
      }
      if (!choices.length) return {...node, score:node.score - (river(node.row) ? 27 : 0)};
      // Keep the best expansion below each move, with a modest beam limit
      // to protect the Chrome video pipeline from expensive planning.
      choices.sort((a,b)=>b.score-a.score);
      let best=node;
      for (const child of choices.slice(0,5)) {
        const candidate=expand(child,depth+1);
        if (candidate.score>best.score) best=candidate;
      }
      return best;
    };
    for(const action of actions) {
      // Evaluate each first action individually, so a greedy branch cannot
      // hide an emergency inward move behind short-term score bonuses.
      const v=rootV;
      const r=frog.row+action.dr;
      const hopTime = r === 0 ? HOME_FLIGHT : STEP;
      const x=frog.x+v*hopTime+action.dc*board.cell;
      if(r<0||r>6)continue;
      if(action.key==='ArrowDown' && (frog.row===5 || rootEdge>0.65))continue;
      const target=safeAt(r,x,hopTime,r===frog.row);
      if(!target)continue;
      if(r===0 && Math.abs(x - frog.x) > board.cell * 0.87)continue;
      if(r===1 && frog.row===2 && !topHasExit(x,STEP))continue;
      if(r===3 && frog.row===4 && !middleHasExit(x,STEP))continue;
      if(action.key===null && (danger || rootEdge<1.45))continue;
      const goalX=home?.x??board.xCenters[6];
      let score=action.key==='ArrowUp'?13:action.key===null?-3:action.key==='ArrowDown'?-32:-1;
      score+=(Math.abs(goalX-frog.x)-Math.abs(goalX-x))/board.cell*(r<=2?4.8:2.5);
      if(r===0)score+=115;
      score+=Math.min(3,Math.max(0,target.margin)/board.cell)*1.8;
      const v2=target.velocity||velocityAt(r,x,STEP);
      const e=river(r)?edgeTime(x,v2):Infinity;
      if(river(r)){
        score+=Math.min(e,2)*2.4;
        if(e<1.15)score-=(1.15-e)*32;
      }
      if(danger && action.key!=='ArrowUp' && action.key!==null &&
        Math.abs(x-(board.left+board.right)/2)<Math.abs(frog.x-(board.left+board.right)/2))score+=13;
      if (frog.row === 3 && rootEdge < 1.35) {
        if (action.key === 'ArrowUp') score += 32;
        if ((rootV > 15 && action.key === 'ArrowLeft') ||
            (rootV < -15 && action.key === 'ArrowRight')) score += 29;
        if ((rootV > 15 && action.key === 'ArrowRight') ||
            (rootV < -15 && action.key === 'ArrowLeft')) score -= 40;
      }
      if(action.key===null && frog.row===1 && home &&
         Math.sign(home.x-frog.x)===Math.sign(v) && rootEdge>1.8)score+=3;
      const node={row:r,x,t:STEP,last:action.key,first:action,score,depth:1};
      const result=expand(node,1);
      // Not every branch can reach home within 3 moves; prefer a state with
      // a robust edge buffer even when it lacks a full crossing route.
      candidates.push({action,result,score:result.score,firstLanding:{r,x},edge:e});
    }
    if(!candidates.length) return {key:null,confidence:0.7,reason:
      danger?'River edge danger: no verified safe escape; pausing untrusted input.':'Waiting for a verifiable river transfer.'};
    candidates.sort((a,b)=>b.score-a.score);
    let chosen=candidates[0];
    // Emergency fallback: if the current platform has very little time left,
    // never choose to wait even if an unrelated far-future branch scored high.
    if(danger && chosen.action.key===null)chosen=candidates.find(c=>c.action.key)||chosen;
    if(chosen.action.key===null)return {key:null,confidence:.87,
      targetHome:home?home.index+1:null,
      reason:`Coasting safely; predicted time to edge ${rootEdge.toFixed(1)}s.`};
    const dest=chosen.firstLanding;
    return { key:chosen.action.key,confidence:0.90,
      reason:`Predictive ${chosen.action.key}: ${Math.max(0,chosen.edge).toFixed(1)}s edge buffer; ${home?'home '+(home.index+1):'seeking safe platform'}.`,
      targetHome:home?home.index+1:null,
      destination:{row:dest.r,col:Math.max(0,Math.min(12,Math.round((dest.x-board.xCenters[0])/board.cell))),
        x:dest.x,y:board.yCenters[dest.r]},
      alternatives:candidates.slice(0,3).map(c=>({key:c.action.key,row:c.firstLanding.r,score:Math.round(c.score*10)/10}))
    };
  }

  function findRiverLaunchColumn(vision, frog, board, home = null) {
    const turtleLane = findLane(vision, 5);
    if (!turtleLane?.objects?.length || !findLane(vision, 4)?.objects?.length) return 8;
    let best = null;
    for (let col = 3; col <= 11; col++) {
      const x = board.xCenters[col];
      const distance = Math.abs(col - frog.col);
      const t = Math.min(1.05, 0.18 + distance * 0.23);
      const turtle = cellSafety(vision, 5, x, board, t);
      if (!turtle.safe) continue;
      const flow = turtleLane.flowVelocity || -100;
      const log = cellSafety(vision, 4, x + flow * 0.26, board, t + 0.26);
      if (!log.safe) continue;
      const score = Math.min(1.4, turtle.margin / board.cell) +
        Math.min(1.8, log.margin / board.cell) - distance * 0.55 +
        (col >= 5 && col <= 10 ? 1.4 : 0) - (col <= 2 ? 1.5 : 0) -
        (home ? Math.abs(col - Math.max(3, Math.min(9, home.col))) * 0.85 : 0);
      if (!best || score > best.score) best = { col, score };
    }
    return best?.col ?? Math.max(3, Math.min(9, home?.col ?? 8));
  }

  function findRoadLaunchColumn(vision, frog, board) {
    // On the bottom bank there is no reason to become trapped at an edge just
    // because a distant home was selected before the river crossing.
    let best = null;
    for (let col = 0; col <= 12; col++) {
      const x = board.xCenters[col];
      const hopsAway = Math.abs(col - frog.col);
      const t = 0.18 + hopsAway * 0.21;
      const first = roadSafe(vision, 11, x, board, t, 0.22);
      const second = roadSafe(vision, 10, x, board, t + 0.28, 0.18);
      // Favor central launch columns to avoid camera/board-edge traps.
      const interior = Math.min(col, 12 - col);
      const score = (first.safe ? 9 : -6) + (second.safe ? 3 : -1) +
        Math.min(3, interior) * 0.85 - hopsAway * 1.45 +
        Math.min(2, Math.max(0, first.margin / board.cell));
      if (!best || score > best.score) best = { col, score };
    }
    return best?.col ?? 6;
  }

  function chooseMove(vision, context = {}) {
    if (!vision?.board || !vision.frog) {
      return { key: null, confidence: 0, reason: 'Paused: frog not confidently detected; no key pressed.' };
    }
    const { board, frog } = vision;
    if (frog.confidence < 0.57 || vision.confidence < 0.65) {
      return { key: null, confidence: 0, reason: 'Paused: visual confidence is below the movement threshold.' };
    }
    if (vision.homes?.length === 5 && vision.homes.every(home => home.occupied)) {
      return { key: null, confidence: 0.8, reason: 'All five home positions appear occupied; waiting for the next level.' };
    }

    // River has different physics: the frog's X continuously changes with
    // its platform. Route it with a rolling predictive look-ahead instead of
    // letting the ordinary one-hop planner treat waiting as stationary.
    if (frog.row >= 1 && frog.row <= 5) {
      const goal = chooseHome(vision, frog, context);
      return riverPlan(vision, context, goal);
    }

    // Home commitment starts at the median, not in traffic. Chasing a bay
    // from the bottom-right corner previously steered into cars.
    const home = frog.row <= 6 ? chooseHome(vision, frog, context) : null;
    // Stage near a safe turtle-to-log transfer. Once across the lowest river
    // rows, continuously align toward the COMMITTED home while there is still
    // room to move, rather than arriving at row 1 three columns away.
    const targetCol = frog.row === 12 ? findRoadLaunchColumn(vision, frog, board) :
      frog.row === 6 ? findRiverLaunchColumn(vision, frog, board, home) :
      frog.row >= 4 && frog.row <= 5 ? Math.max(3, Math.min(9, home?.col ?? 8)) :
      (home ? home.col : frog.col);
    // Arrival roughly matches one discrete Frogger hop plus the input latency.
    const arrival = 0.18;
    // Avoid backtracking just because an opening is temporarily blocked.
    // Escape downward only if the cell the frog currently occupies is predicted
    // to become unsafe soon (traffic or a platform ending).
    let imminentDanger = false;
    if (frog.row >= 7 && frog.row <= 11) {
      imminentDanger = !roadSafe(vision, frog.row, frog.x, board, 0.03).safe;
    }
    let currentDrift = 0;
    let currentPlatform = null;
    let currentVelocity = 0;
    let genuineEdgeEmergency = false;
    if (frog.row >= 1 && frog.row <= 5) {
      currentPlatform = platformAt(vision, frog.row, frog.x, 0, board, false);
      const lane = findLane(vision, frog.row);
      currentVelocity = currentPlatform?.velocity || lane?.flowVelocity || 0;
      currentDrift = currentVelocity * arrival;
      const forwardX = frog.x + currentVelocity * 0.90;
      const nearEdge = forwardX < board.left + board.cell * 1.40 ||
        forwardX > board.right - board.cell * 1.40;
      const futureSupport = platformAt(vision, frog.row, forwardX, 0.90, board, false);
      imminentDanger = nearEdge || !futureSupport || futureSupport.margin < board.cell * 0.08;
      // A currently unrecognizable platform is NOT evidence that going back
      // down is safe; the previous version repeatedly retreated from logs.
      // Downward moves in the river are reserved for a physically verified
      // emergency at the board edge, never an uncertain future-support guess.
      genuineEdgeEmergency = !!currentPlatform &&
        Math.min(frog.x - board.left, board.right - frog.x) < board.cell * 1.40 &&
        currentPlatform.edgeSeconds < 0.62;
    }
    // A floating frog cannot wrap across the screen. v0.1.5 wrapped its
    // projected X when drifting off the board and invented escape routes.
    const baseX = frog.x + currentDrift;
    const moves = [
      { key: 'ArrowUp', dr: -1, dc: 0, label: 'hop forward' },
      { key: 'ArrowLeft', dr: 0, dc: -1, label: 'shift left' },
      { key: 'ArrowRight', dr: 0, dc: 1, label: 'shift right' },
      { key: 'ArrowDown', dr: 1, dc: 0, label: 'retreat' }
    ];
    const candidates = [];
    // If straight ahead is obstructed, a lateral move is useful when it leads
    // to a safe next hop. Do not decide from the score of the sideways hop alone.
    const forwardNow = frog.row > 0
      ? cellSafety(vision, frog.row - 1, baseX, board, arrival)
      : { safe: false };
    const onBank = frog.row === 6 || frog.row === 12;
    const homeOffset = Math.abs(targetCol - frog.col);

    for (const move of moves) {
      const row = frog.row + move.dr;
      const col = frog.col + move.dc;
      if (row < 0 || row > 12 || col < 0 || col > 12) continue;
      if (move.key === 'ArrowDown' && (!imminentDanger ||
          (frog.row >= 1 && frog.row <= 5 && !genuineEdgeEmergency))) continue;
      let x = baseX + move.dc * board.cell;
      if (move.dc !== 0) x = frog.row >= 1 && frog.row <= 5 ?
        baseX + move.dc * board.cell : board.xCenters[col];
      // River movement is physical, not wraparound. A platform re-entering
      // from the other side will not carry our frog with it.
      else if (frog.row < 1 || frog.row > 5) x = frog.x;
      if (x < board.left + board.cell * 0.32 || x > board.right - board.cell * 0.32) continue;
      // A home only exists in columns 0, 3, 6, 9 and 12.
      if (row === 0 && ![0, 3, 6, 9, 12].includes(col)) continue;
      const safety = cellSafety(vision, row, x, board, arrival);
      if (!safety.safe) continue;
      if (row >= 1 && row <= 5) {
        const destinationLane = findLane(vision, row);
        const futureDrift = destinationLane?.flowVelocity || 0;
        const futureX = x + futureDrift * 0.38;
        const futurePlatform = platformAt(vision, row, futureX, arrival + 0.38, board, true);
        // Do not enter a platform that will be over the edge before we can
        // take the next hop. Check its support AFTER the landing too.
        if (!futurePlatform || futurePlatform.edgeSeconds < (row === 1 ? 0.12 : 0.34)) continue;
        if (row >= 2 && futurePlatform.edgeSeconds < 1.0) {
          const outgoing = cellSafety(vision, row - 1, futureX, board, arrival + 0.43);
          const inward = currentVelocity < 0 ? futureX + board.cell : futureX - board.cell;
          const sideways = platformAt(vision, row, inward, arrival + 0.43, board, true);
          if (!outgoing.safe && !sideways) continue;
        }
      }
      // Never enter the final two river rows miles away from the selected
      // EMPTY bay. Being carried toward the opposite edge on a top log is a
      // common way to die with plenty of remaining time on the clock.
      if (home && move.key === 'ArrowUp' && row >= 1 && row <= 2) {
        const maxDistance = (row === 1 ? 2.4 : 3.5) * board.cell;
        const landingLane = findLane(vision, row);
        const driftAtLanding = (landingLane?.flowVelocity || 0) * 0.24;
        if (Math.abs(home.x - (x + driftAtLanding)) > maxDistance) continue;
      }
      if (frog.row === 6 && move.key === 'ArrowUp') {
        const turtleLane = findLane(vision, 5);
        const logLane = findLane(vision, 4);
        // An unmoving/stale guess of river speed is not a safe launch model.
        if (!turtleLane || !logLane || (turtleLane.samples || 0) < 4 ||
            (logLane.samples || 0) < 4 ||
            Math.abs(turtleLane.flowVelocity || 0) < 18 ||
            Math.abs(logLane.flowVelocity || 0) < 18) continue;
        const turtleNow = cellSafety(vision, 5, x, board, arrival);
        const nextX = x + (turtleLane.flowVelocity || 0) * 0.28;
        const logNext = cellSafety(vision, 4, nextX, board, arrival + 0.28);
        const logLater = cellSafety(vision, 4,
          nextX + (logLane.flowVelocity || 0) * 0.24, board, arrival + 0.52);
        if (!turtleNow.safe || !logNext.safe || !logLater.safe ||
            turtleNow.margin < board.cell * 0.22 || logNext.margin < board.cell * 0.20) continue;
      }
      if (frog.row >= 1 && frog.row <= 5 && !currentPlatform && move.dc !== 0 &&
          !platformAt(vision, row, x, arrival, board, true)) continue;

      const progress = frog.row - row;
      const homeDistance = Math.abs(targetCol - col);
      const nearRiver = frog.row <= 6;
      let score = progress * (nearRiver ? 8.5 : 5.2) -
        homeDistance * (frog.row >= 3 && frog.row <= 6 ? 0.40 : 1.35);
      if (move.key === 'ArrowDown') score -= 9.5;
      if (move.dc !== 0) score -= 0.45;
      // Align toward an unoccupied home on safe banks. v0.1.3 reduced this
      // bonus too much, which caused the frog to always prefer Up.
      if (onBank && homeOffset > 0 && frog.row !== 6) {
        const getsCloser = Math.abs(targetCol - col) < homeOffset;
        if (move.dc !== 0 && getsCloser) score += 8.0;
        if (move.key === 'ArrowUp') score -= 4.5;
      }
      if (move.dc !== 0) {
        const getsCloser = Math.abs(targetCol - col) < homeOffset;
        if (!getsCloser) score -= 1.5;
        // Time on a log/turtle is limited. Align to the selected home EARLY.
        // This grows stronger approaching the last two river rows, when a
        // lateral hop becomes the only route to the correct home center.
        if (frog.row >= 1 && frog.row <= 5 && home && getsCloser) {
          score += Math.min(22, (7 - frog.row) * 2.7 + Math.min(homeOffset, 5) * 2);
        }
        const reversing = context.lastConfirmed &&
          context.lastConfirmed.row === frog.row &&
          context.now - context.lastConfirmed.at < 1000 &&
          ((move.key === 'ArrowLeft' && context.lastConfirmed.key === 'ArrowRight') ||
           (move.key === 'ArrowRight' && context.lastConfirmed.key === 'ArrowLeft'));
        // A back-and-forth reversal normally wastes time. Exceptions are
        // allowed when the current position is in immediate danger.
        if (reversing && !imminentDanger) score -= 10;
        const nextForward = row > 0
          ? cellSafety(vision, row - 1, x, board, arrival + 0.30)
          : { safe: false };
        // Critical: when Up is blocked, shifting to a safe adjacent column
        // can be the only way to progress. v0.1.3 instead chose Wait.
        if (!forwardNow.safe && nextForward.safe) score += 8.5;
        else if (!onBank && !nextForward.safe) score -= 2.5;
        else if (forwardNow.safe && !onBank) score -= 3;
      }
      if (frog.row === 6) {
        // The median is safe. Do NOT jump onto left-moving turtles unless
        // a log transfer will be available soon afterward. Use the bank to
        // reposition and time the two-hop crossing instead.
        const launchX = move.key === 'ArrowUp' ? x : x;
        const turtle = cellSafety(vision, 5, launchX, board, arrival + (move.dc ? 0.20 : 0));
        const nextX = launchX + (findLane(vision, 5)?.flowVelocity || -100) * 0.26;
        const log = cellSafety(vision, 4, nextX, board, arrival + (move.dc ? 0.47 : 0.28));
        const workable = turtle.safe && log.safe;
        if (move.key === 'ArrowUp') {
          score += workable ? 14.0 : -24.0;
        } else if (move.dc !== 0) {
          score += workable ? 9.0 : -2.0;
          if (col >= 6 && col <= 10) score += 2.0;
          if (col <= 3) score -= 5.0;
        }
      } else if (frog.row >= 1 && frog.row <= 5) {
        // Don't follow the nearest-home direction blindly while being swept
        // left on a turtle. Climb onto logs first, with deliberate transfers.
        if (row < frog.row && row >= 1) {
          score += 5.0;
          if (frog.row === 5 && row === 4) score += 9.0;
        }
        if (move.dc !== 0) {
          const ahead = cellSafety(vision, frog.row - 1,
            x + currentVelocity * 0.23, board, arrival + 0.24);
          if (ahead.safe) score += 8.0;
          else score -= 4.0;
        }
        const edge = Math.min(x - board.left, board.right - x);
        if (edge < board.cell * 2.1) score -= 13.0;
        // A platform carrying the frog towards the edge makes waiting an
        // active hazard, not a neutral option. Prefer moving inward/upward.
        if (imminentDanger && move.dc !== 0 &&
            ((currentVelocity < -15 && move.dc > 0) ||
             (currentVelocity > 15 && move.dc < 0))) score += 13.0;
        if (move.key === 'ArrowDown') score -= 30;
        if (move.key === 'ArrowUp' && home && frog.row <= 3 &&
            Math.abs(home.col - col) >= 3) score -= 7 * (Math.abs(home.col - col) - 2);
        // When choosing a transfer, favor a landing that leaves a second
        // supported hop available. A dead-end log edge is not a good shortcut.
        if (row >= 2 && row <= 5) {
          const nextLane = findLane(vision, row);
          const projectedX = x + (nextLane?.flowVelocity || 0) * 0.24;
          if (cellSafety(vision, row - 1, projectedX, board, arrival + 0.24).safe) score += 4.5;
          else if (move.key === 'ArrowUp' && !imminentDanger) score -= 2.5;
        }
      }
      if (row >= 1 && row <= 5 && safety.margin < board.cell * 0.20) score -= 6;
      if (row === 0) score += 35;
      // Prefer generous gaps/platform centers, not barely passable edges.
      score += Math.min(2.2, Math.max(0, safety.margin / board.cell) * 1.7);
      if (move.key === 'ArrowUp' && row >= 1 && row <= 5) score += 0.45;
      candidates.push({ ...move, row, col, x, score, safety });
    }

    if (!candidates.length) {
      return { key: null, confidence: 0.78, reason: 'Waiting for a clear gap; no safe hop is currently available (backtracking avoided).'  };
    }
    candidates.sort((a, b) => b.score - a.score);
    let best = candidates[0];
    // A log's horizontal drift can deliver the frog precisely into the
    // chosen home. Oscillating left/right while it drifts is both dangerous
    // and counterproductive. Coast briefly only if there is ample remaining
    // support and enough time to hop into the bay afterward.
    if (frog.row === 1 && home && !candidates.some(c => c.key === 'ArrowUp') &&
        currentPlatform && Math.abs(currentVelocity) >= 18 &&
        Math.sign(home.x - frog.x) === Math.sign(currentVelocity)) {
      const secondsToAlign = Math.abs(home.x - frog.x) / Math.abs(currentVelocity);
      if (secondsToAlign <= 1.25 &&
          currentPlatform.edgeSeconds > secondsToAlign + 0.26 &&
          currentPlatform.margin > board.cell * 0.16) {
        return { key: null, confidence: 0.92,
          reason: 'Riding the top log into the selected home before jumping.' };
      }
    }
    if (frog.row === 12) {
      // Starting bank: advancing through a verified traffic gap is better
      // than chasing a changing preferred column. Do NOT patrol endlessly
      // left/right while the cars move past.
      const go = candidates.find(c => c.key === 'ArrowUp');
      if (go) best = go;
      else {
        const sideways = candidates.filter(c =>
          (c.key === 'ArrowLeft' || c.key === 'ArrowRight') &&
          ((c.col >= 2 && c.col <= 10) ||
            (frog.col < 2 && c.col > frog.col) ||
            (frog.col > 10 && c.col < frog.col)) &&
          (cellSafety(vision, 11, board.xCenters[c.col], board, arrival + 0.22).safe ||
            (frog.col < 2 && c.col > frog.col) ||
            (frog.col > 10 && c.col < frog.col)));
        if (!sideways.length) return { key: null, confidence: 0.88,
          reason: 'Waiting on the safe starting bank for a verified traffic gap.' };
        sideways.sort((a,b) => {
          const fromCurrentA = Math.abs(a.col - 6),fromCurrentB = Math.abs(b.col - 6);
          return a.score - fromCurrentA * 0.9 < b.score - fromCurrentB * 0.9 ? 1 : -1;
        });
        best = sideways[0];
      }
    }
    // At the uppermost log, a sideways step AWAY from the chosen home is
    // usually counterproductive. Let the log carry us closer when there is
    // enough remaining support, rather than oscillating every 200 ms.
    if (frog.row === 1 && home && (best.key === 'ArrowLeft' || best.key === 'ArrowRight') &&
        !imminentDanger && currentPlatform?.edgeSeconds > 1.0 &&
        Math.abs(home.x - best.x) > Math.abs(home.x - baseX) + board.cell * 0.12) {
      return { key: null, confidence: 0.88,
        reason: 'Riding the top log instead of shifting away from the selected home.' };
    }
    // The median is a safe place to WAIT. Without a two-hop continuation,
    // stop shifting sideways once positioned for a useful crossing.
    if (frog.row === 6 && best.key !== 'ArrowUp' && best.score < 3.0 && frog.col === targetCol) {
      return { key: null, confidence: 0.86,
        reason: 'Waiting on the median for a turtle-to-log transfer instead of drifting toward an edge.' };
    }
    // Wait instead of taking a sideways hop without a good continuation.
    // A well-supported lateral route earns a look-ahead bonus above this gate.
    if (!imminentDanger && !onBank && frog.row >= 7 &&
        best.key !== 'ArrowUp' && best.score < 0.8) {
      return { key: null, confidence: 0.85,
        reason: 'Waiting for a usable sideways-to-forward route.' };
    }
    const confidence = Math.min(0.96, 0.66 + Math.min(0.25, best.safety.margin / board.cell * 0.12));
    return {
      key: best.key,
      confidence,
      reason: `${best.label} to row ${best.row + 1}, column ${best.col + 1}; ${best.safety.reason}`,
      targetHome: home ? home.index + 1 : null,
      destination: { row: best.row, col: best.col, x: best.x, y: board.yCenters[best.row] },
      alternatives: candidates.slice(0, 3).map(c => ({ key: c.key, row: c.row, col: c.col, score: Math.round(c.score * 10) / 10 }))
    };
  }

  globalThis.FrogStrategy = { chooseMove };
})();
