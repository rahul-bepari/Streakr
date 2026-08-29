/**
 * script.js — Streakr application logic
 * ═════════════════════════════════════════════════════════════
 * ARCHITECTURE OVERVIEW
 *
 * This is an offline-first app: every write goes to IndexedDB (db.js)
 * FIRST, and the UI re-renders FROM that write's result — never the
 * other way around. That means the app behaves identically whether
 * you're online, offline, or the optional backend sync (bottom of
 * this file) is connected or not. The "backend" is treated as just
 * another subscriber to local state changes, not the source of truth.
 *
 * STREAK MODEL (read this before touching streak code)
 * Streakr tracks two kinds of streak:
 *  1. Per-habit streaks — cosmetic, shown on each habit's card/row,
 *     computed directly from that habit's own log dates.
 *  2. The OVERALL streak — the big hero flame, exactly like Duolingo's
 *     single daily streak: it only cares whether you completed *any*
 *     habit today, not which one. This is what streak freezes protect,
 *     and what the "famous hook" (flame growth, freeze, XP) revolves
 *     around. Keeping ONE protected streak (rather than per-habit
 *     freezes) keeps the freeze mechanic legible and matches the
 *     product it's modeled on.
 *
 * TIMEZONE HANDLING
 * "Today" is a local-calendar concept, not a UTC one. We never store
 * or compare raw Date/timestamp objects for streak logic — everything
 * goes through localDateKey(), which reads getFullYear/Month/Date in
 * the *browser's* local timezone and returns 'YYYY-MM-DD'. That string
 * is what's stored in logs, compared for "is this the same day", and
 * diffed (as whole calendar days, not 24h windows — see daysBetweenKeys)
 * to compute streak gaps. This avoids the classic bug where a habit
 * done at 11:58pm and 12:02am reads as two different UTC days for a
 * user in a timezone west of Greenwich, silently breaking their streak.
 */

import { DB } from './db.js';

// ── Constants ─────────────────────────────────────────────────
const XP_PER_CHECK = 10;
const XP_PERFECT_DAY_BONUS = 25;
const MAX_FREEZES = 5;
const FREEZE_EARNED_EVERY = 7; // +1 freeze per 7-day overall streak milestone
const HEATMAP_WEEKS = 53;

const PALETTE = ['#FF6B35', '#FFB627', '#63C7D9', '#8BD17C', '#C792EA', '#F26D8D', '#5B8DEF', '#E8491E'];

// Hand-authored line-icon path data (viewBox 0 0 24 24), reused for the
// habit icon picker AND achievement badges — no icon library.
const ICON_PATHS = {
  flame: 'M12 2c-1 6-8 9-8 16a8 8 0 0 0 16 0c0-3-1-5-2-6.5.3 2.5-1 4-2.5 4.8 1-4-1-7-4-9.3.6 3-.6 5-2.4 6C9 10 9 6 12 2z',
  book: 'M4 4.5c2.5-1 5.5-1 8 0v15c-2.5-1-5.5-1-8 0v-15Z M12 4.5c2.5-1 5.5-1 8 0v15c-2.5-1-5.5-1-8 0v-15Z',
  dumbbell: 'M4 9v6M2 10v4M20 9v6M22 10v4M7 12h10M6 8v8M18 8v8',
  drop: 'M12 3s7 7.5 7 12.5A7 7 0 0 1 5 15.5C5 10.5 12 3 12 3Z',
  moon: 'M20 14.5A8.5 8.5 0 1 1 9.5 4 6.8 6.8 0 0 0 20 14.5Z',
  sun: 'M12 6.5A5.5 5.5 0 1 0 12 17.5 5.5 5.5 0 0 0 12 6.5ZM12 1.5v2.4M12 20v2.5M4.2 4.2l1.7 1.7M18 18l1.8 1.8M1.5 12h2.5M20 12h2.5M4.2 19.8l1.7-1.7M18 6l1.8-1.8',
  code: 'm9 8-5 4 5 4M15 8l5 4-5 4M13 5l-2 14',
  run: 'M13 4.5a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2ZM6 21l3-5 2-2-1-5 3 2 2 4h3M9 14l2-3 3 1',
  brush: 'M18 2 8 12l2 2 10-10-2-2Z M9 13l-2 2c-1 1-1 3-3 4 2 0 4 0 5-1l2-2-2-3Z',
  heart: 'M12 20s-7-4.4-9.5-9A5.5 5.5 0 0 1 12 5.5 5.5 5.5 0 0 1 21.5 11c-2.5 4.6-9.5 9-9.5 9Z',
  trophy: 'M8 4h8v4a4 4 0 0 1-8 0V4ZM4 5h4v2a3 3 0 0 1-4-3ZM20 5h-4v2a3 3 0 0 0 4-3ZM10 15h4v3h-4zM7 21h10',
  shield: 'M12 2 4 5v6c0 5 3.5 8.5 8 11 4.5-2.5 8-6 8-11V5l-8-3Z',
  calendar: 'M4 5h16v16H4V5ZM4 9h16M8 3v4M16 3v4',
  spark: 'M12 2v6M12 16v6M2 12h6M16 12h6M5 5l4 4M15 15l4 4M19 5l-4 4M9 15l-4 4',
  medal: 'M9 2h6l2 6-5 4-5-4 2-6Z M12 12a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z',
  leaf: 'M20 4C10 4 4 10 4 18v2h2c8 0 14-6 14-16Z M6 20 18 8',
  water: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z',
};

const HABIT_ICON_CHOICES = ['flame','book','dumbbell','drop','moon','sun','code','run','brush','heart','leaf','target'];

function svgIcon(pathKey, { stroke = 'currentColor', fill = 'none', strokeWidth = 2 } = {}) {
  const d = ICON_PATHS[pathKey] || ICON_PATHS.flame;
  return `<svg viewBox="0 0 24 24" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${d.split(' M').map((seg,i)=>`<path d="${i===0?seg:'M'+seg}"/>`).join('')}</svg>`;
}

function badgeSvg(pathKey, colorA, colorB, locked) {
  const gradId = `bg-${pathKey}-${Math.random().toString(36).slice(2,7)}`;
  return `<svg viewBox="0 0 64 64" fill="none">
    <defs><linearGradient id="${gradId}" x1="0" y1="0" x2="64" y2="64">
      <stop offset="0" stop-color="${colorA}"/><stop offset="1" stop-color="${colorB}"/>
    </linearGradient></defs>
    <circle cx="32" cy="32" r="30" fill="${locked ? 'var(--surface-2)' : `url(#${gradId})`}" stroke="var(--line)"/>
    <g transform="translate(16,16) scale(1.3)" stroke="${locked ? 'var(--fg-faint)' : '#1a1208'}" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round">
      ${ICON_PATHS[pathKey].split(' M').map((seg,i)=>`<path d="${i===0?seg:'M'+seg}"/>`).join('')}
    </g>
  </svg>`;
}

// ── Achievement definitions ──────────────────────────────────
// `check(ctx)` runs after every state-changing action against a fresh
// context snapshot; returning true unlocks it (idempotent — already
// unlocked ids are skipped before check() is even called).
const ACHIEVEMENTS = [
  { id: 'first-flame', name: 'First Flame', desc: 'Complete your first habit', icon: 'flame', colors: ['#FFB627','#FF6B35'],
    check: (ctx) => ctx.totalCompletions >= 1 },
  { id: 'week-warrior', name: 'Week Warrior', desc: 'Reach a 7-day streak', icon: 'shield', colors: ['#63C7D9','#3E9CAE'],
    check: (ctx) => ctx.overallStreak >= 7 },
  { id: 'month-master', name: 'Month Master', desc: 'Reach a 30-day streak', icon: 'trophy', colors: ['#FFB627','#E8491E'],
    check: (ctx) => ctx.overallStreak >= 30 },
  { id: 'century', name: 'Century', desc: 'Reach a 100-day streak', icon: 'medal', colors: ['#C792EA','#5B8DEF'],
    check: (ctx) => ctx.overallStreak >= 100 },
  { id: 'frost-guard', name: 'Frost Guard', desc: 'Use a streak freeze', icon: 'spark', colors: ['#63C7D9','#3E9CAE'],
    check: (ctx) => ctx.freezesUsedTotal >= 1 },
  { id: 'multi-tasker', name: 'Multi-Tasker', desc: 'Track 5 habits at once', icon: 'target', colors: ['#8BD17C','#4E9B3C'],
    check: (ctx) => ctx.activeHabitCount >= 5 },
  { id: 'perfect-day', name: 'Perfect Day', desc: 'Complete every habit in one day (3+)', icon: 'sun', colors: ['#FFB627','#FF6B35'],
    check: (ctx) => ctx.hadPerfectDay },
  { id: 'comeback', name: 'The Comeback', desc: 'Rebuild a streak to 7 after losing one', icon: 'leaf', colors: ['#8BD17C','#63C7D9'],
    check: (ctx) => ctx.hadComeback },
  { id: 'night-owl', name: 'Night Owl', desc: 'Check in after 11pm', icon: 'moon', colors: ['#5B8DEF','#2C3E91'],
    check: (ctx) => ctx.lastCheckHour >= 23 },
  { id: 'early-bird', name: 'Early Bird', desc: 'Check in before 7am', icon: 'sun', colors: ['#FFB627','#F26D8D'],
    check: (ctx) => ctx.lastCheckHour !== null && ctx.lastCheckHour < 7 },
];

// ── Date helpers (timezone-safe) ─────────────────────────────
function localDateKey(d = new Date()) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function keyToDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function daysBetweenKeys(a, b) {
  // Whole-calendar-day difference, immune to DST hour shifts because
  // we zero out to local midnight for both dates before diffing.
  const da = keyToDate(a), db = keyToDate(b);
  return Math.round((db - da) / 86400000);
}
function addDaysKey(key, n) {
  const d = keyToDate(key);
  d.setDate(d.getDate() + n);
  return localDateKey(d);
}
function uid() { return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; }

// ── In-memory state (hydrated from IndexedDB on boot) ────────
const state = {
  habits: [],            // [{id,name,icon,color,order,archived,currentStreak,longestStreak,lastCompletedDate}]
  logsByHabit: new Map(),// habitId -> [{id,date,...}]  sorted asc
  logsByDate: new Map(), // date -> Set(habitId)  for fast "perfect day" / heatmap lookups
  achievements: new Set(),
  xp: 0,
  level: 1,
  overallStreak: 0,
  overallLongest: 0,
  lastActiveDate: null,  // last date the overall streak counted
  freezesAvailable: 0,
  freezesUsedTotal: 0,
  freezeAppliedDates: new Set(),
  theme: 'dark',
  selectedHabitId: null,      // sidebar selection (filters nothing critical, mostly UI focus)
  heatmapHabitId: 'all',
};

// ═════════════════════════════════════════════════════════════
// BOOT
// ═════════════════════════════════════════════════════════════
async function boot() {
  registerServiceWorker();
  await hydrateState();
  evaluateOverallStreakOnLoad(); // catch up on days missed while app was closed
  applyTheme(state.theme);
  buildIconPicker();
  buildSwatchPicker();
  renderAll();
  bindGlobalEvents();
  startLeaderboardSync();
  scheduleReminderIfEnabled();
  seedDemoIfEmpty();
}

async function hydrateState() {
  const [habits, logs, achievements, xp, level, overallStreak, overallLongest,
         lastActiveDate, freezesAvailable, freezesUsedTotal, theme, freezeDates] = await Promise.all([
    DB.getHabits(), DB.getAllLogs(), DB.getAchievements(),
    DB.getMeta('xp', 0), DB.getMeta('level', 1),
    DB.getMeta('overallStreak', 0), DB.getMeta('overallLongest', 0),
    DB.getMeta('lastActiveDate', null), DB.getMeta('freezesAvailable', 1),
    DB.getMeta('freezesUsedTotal', 0), DB.getMeta('theme', 'dark'),
    DB.getMeta('freezeAppliedDates', []),
  ]);

  state.habits = habits.sort((a, b) => a.order - b.order);
  state.logsByHabit.clear();
  state.logsByDate.clear();
  for (const log of logs) {
    if (!state.logsByHabit.has(log.habitId)) state.logsByHabit.set(log.habitId, []);
    state.logsByHabit.get(log.habitId).push(log);
    if (!state.logsByDate.has(log.date)) state.logsByDate.set(log.date, new Set());
    state.logsByDate.get(log.date).add(log.habitId);
  }
  for (const arr of state.logsByHabit.values()) arr.sort((a, b) => a.date.localeCompare(b.date));

  state.achievements = new Set(achievements.map(a => a.id));
  state.xp = xp; state.level = level;
  state.overallStreak = overallStreak; state.overallLongest = overallLongest;
  state.lastActiveDate = lastActiveDate;
  state.freezesAvailable = freezesAvailable; state.freezesUsedTotal = freezesUsedTotal;
  state.freezeAppliedDates = new Set(freezeDates);
  state.theme = theme;
  if (state.habits.length) state.selectedHabitId = state.habits[0].id;
}

async function seedDemoIfEmpty() {
  if (state.habits.length > 0) return;
  // Friendly first-run seed so the app never opens to a totally blank
  // slate — replace-or-delete freely, this is just onboarding sugar.
  const starter = { name: 'Drink water', icon: 'drop', color: PALETTE[2] };
  await createHabit(starter.name, starter.icon, starter.color);
}

// ═════════════════════════════════════════════════════════════
// STREAK + XP ENGINE
// ═════════════════════════════════════════════════════════════

/** Recompute a single habit's own current/longest streak from its logs. */
function recomputeHabitStreak(habit) {
  const logs = state.logsByHabit.get(habit.id) || [];
  if (logs.length === 0) { habit.currentStreak = 0; habit.lastCompletedDate = null; return; }
  const dates = logs.map(l => l.date);
  const today = localDateKey();

  let longest = 1, run = 1;
  for (let i = 1; i < dates.length; i++) {
    run = daysBetweenKeys(dates[i - 1], dates[i]) === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  habit.longestStreak = Math.max(habit.longestStreak || 0, longest);

  const last = dates[dates.length - 1];
  const gapFromToday = daysBetweenKeys(last, today);
  if (gapFromToday > 1) {
    // Missed at least one full day since — this habit's own streak is over.
    habit.currentStreak = 0;
  } else {
    habit.currentStreak = run;
  }
  habit.lastCompletedDate = last;
}

/**
 * Advance the OVERALL streak because `dateKey` now has at least one
 * completion. Handles: same-day idempotency, a clean +1 for a
 * consecutive day, and bridging a gap with streak freezes when enough
 * are banked (auto-consumed oldest-gap-day-first). If the gap is too
 * large to cover, the streak honestly resets to 1 — no silent fudging.
 */
function advanceOverallStreak(dateKey) {
  if (state.lastActiveDate === dateKey) return { changed: false };

  if (!state.lastActiveDate) {
    state.overallStreak = 1;
    state.lastActiveDate = dateKey;
    return { changed: true, brokeStreak: false };
  }

  const gap = daysBetweenKeys(state.lastActiveDate, dateKey);
  let brokeStreak = false;
  let freezesUsed = 0;

  if (gap === 1) {
    state.overallStreak += 1;
  } else if (gap > 1) {
    const missedDays = gap - 1;
    // A freeze applied in advance to a specific missed day (via the
    // "use a freeze on today" button) already covers that day — only
    // count days that weren't pre-covered.
    let uncoveredMissed = 0;
    for (let i = 1; i <= missedDays; i++) {
      const missedKey = addDaysKey(state.lastActiveDate, i);
      if (!state.freezeAppliedDates.has(missedKey)) uncoveredMissed++;
    }
    if (uncoveredMissed <= state.freezesAvailable) {
      // Enough banked freezes to silently bridge the rest of the gap.
      for (let i = 1; i <= missedDays; i++) {
        const missedKey = addDaysKey(state.lastActiveDate, i);
        if (!state.freezeAppliedDates.has(missedKey)) {
          state.freezeAppliedDates.add(missedKey);
          state.freezesAvailable -= 1;
          state.freezesUsedTotal += 1;
          freezesUsed++;
        }
      }
      state.overallStreak += 1; // the streak survives, today extends it
    } else {
      brokeStreak = state.overallStreak > 0;
      state.overallStreak = 1; // streak resets, today starts a new one
    }
  }

  state.lastActiveDate = dateKey;
  state.overallLongest = Math.max(state.overallLongest, state.overallStreak);

  // Earn a freeze every FREEZE_EARNED_EVERY-day milestone, capped.
  if (state.overallStreak > 0 && state.overallStreak % FREEZE_EARNED_EVERY === 0 && state.freezesAvailable < MAX_FREEZES) {
    state.freezesAvailable = Math.min(MAX_FREEZES, state.freezesAvailable + 1);
  }

  return { changed: true, brokeStreak, freezesUsed };
}

/**
 * Runs once on app boot to catch up on real-world days that passed
 * while the app was closed — otherwise a user who missed two days
 * would still see yesterday's streak number until their next check-in,
 * which reads as the app "not knowing" they broke their streak.
 */
function evaluateOverallStreakOnLoad() {
  const today = localDateKey();
  if (!state.lastActiveDate || state.lastActiveDate === today) return;
  const gap = daysBetweenKeys(state.lastActiveDate, today);
  if (gap <= 1) return; // yesterday is still "alive" until end of today

  const missedDays = gap - 1;
  let uncoveredMissed = 0;
  for (let i = 1; i <= missedDays; i++) {
    const missedKey = addDaysKey(state.lastActiveDate, i);
    if (!state.freezeAppliedDates.has(missedKey)) uncoveredMissed++;
  }
  if (uncoveredMissed > state.freezesAvailable) {
    // Not enough freezes banked to have survived the gap — the streak
    // was already lost in the real world; reflect that honestly now.
    if (state.overallStreak > 0) {
      state.overallStreak = 0;
      state.lastActiveDate = null;
      persistMeta();
      queueMicrotask(() => showToast(`Your streak ended at ${state.overallLongest} days — start a new one today.`));
    }
  }
  // If freezes *could* cover it, we leave the resolution to the next
  // actual check-in (advanceOverallStreak) so freezes are only spent
  // when the user comes back and re-engages, not pre-emptively.
}

function xpForLevel(level) { return 100 + (level - 1) * 50; }

function addXp(amount) {
  state.xp += amount;
  let leveledUp = false;
  while (state.xp >= xpForLevel(state.level)) {
    state.xp -= xpForLevel(state.level);
    state.level += 1;
    leveledUp = true;
  }
  return leveledUp;
}

function buildAchievementContext(extra = {}) {
  const totalCompletions = [...state.logsByHabit.values()].reduce((s, arr) => s + arr.length, 0);
  return {
    totalCompletions,
    overallStreak: state.overallStreak,
    freezesUsedTotal: state.freezesUsedTotal,
    activeHabitCount: state.habits.filter(h => !h.archived).length,
    hadPerfectDay: extra.hadPerfectDay || false,
    hadComeback: extra.hadComeback || false,
    lastCheckHour: extra.lastCheckHour ?? null,
  };
}

async function evaluateAchievements(extra) {
  const ctx = buildAchievementContext(extra);
  const unlocked = [];
  for (const a of ACHIEVEMENTS) {
    if (state.achievements.has(a.id)) continue;
    if (a.check(ctx)) {
      state.achievements.add(a.id);
      await DB.unlockAchievement(a.id);
      unlocked.push(a);
    }
  }
  return unlocked;
}

// ═════════════════════════════════════════════════════════════
// ACTIONS (all persist to IndexedDB, then re-render)
// ═════════════════════════════════════════════════════════════

async function createHabit(name, icon, color) {
  const habit = {
    id: uid(), name, icon, color,
    order: state.habits.length,
    archived: false,
    currentStreak: 0, longestStreak: 0,
    lastCompletedDate: null,
    createdAt: new Date().toISOString(),
  };
  state.habits.push(habit);
  state.logsByHabit.set(habit.id, []);
  await DB.putHabit(habit);
  state.selectedHabitId = habit.id;
  renderAll();
}

async function updateHabit(id, patch) {
  const habit = state.habits.find(h => h.id === id);
  if (!habit) return;
  Object.assign(habit, patch);
  await DB.putHabit(habit);
  renderAll();
}

async function deleteHabitById(id) {
  await DB.deleteHabit(id);
  state.habits = state.habits.filter(h => h.id !== id);
  state.logsByHabit.delete(id);
  for (const set of state.logsByDate.values()) set.delete(id);
  state.habits.forEach((h, i) => { h.order = i; DB.putHabit(h); });
  renderAll();
}

async function reorderHabits(newOrderIds) {
  newOrderIds.forEach((id, i) => {
    const h = state.habits.find(x => x.id === id);
    if (h) h.order = i;
  });
  state.habits.sort((a, b) => a.order - b.order);
  await Promise.all(state.habits.map(h => DB.putHabit(h)));
  renderAll();
}

/** The core loop: toggling a habit's completion for today. */
async function toggleToday(habitId) {
  const habit = state.habits.find(h => h.id === habitId);
  if (!habit) return;
  const today = localDateKey();
  const existing = await DB.getLog(habitId, today);

  if (existing) {
    // Undo — lets people correct an accidental tap without fear.
    await DB.deleteLog(existing.id);
    const arr = state.logsByHabit.get(habitId) || [];
    state.logsByHabit.set(habitId, arr.filter(l => l.id !== existing.id));
    state.logsByDate.get(today)?.delete(habitId);
    recomputeHabitStreak(habit);
    // Only unwind the overall streak if this was the LAST habit logged
    // today (i.e. today is no longer "active" at all).
    if (!(state.logsByDate.get(today)?.size)) {
      if (state.lastActiveDate === today) {
        state.overallStreak = Math.max(0, state.overallStreak - 1);
        state.lastActiveDate = state.overallStreak > 0 ? addDaysKey(today, -1) : null;
      }
    }
    await persistMeta();
    renderAll();
    return { checked: false };
  }

  const now = new Date();
  const wasBrokenBefore = state.overallStreak === 0;
  const log = { habitId, date: today, completedAt: now.toISOString(), xpEarned: XP_PER_CHECK, usedFreeze: false };
  const savedId = await DB.putLog(log);
  log.id = savedId;
  if (!state.logsByHabit.has(habitId)) state.logsByHabit.set(habitId, []);
  state.logsByHabit.get(habitId).push(log);
  state.logsByHabit.get(habitId).sort((a, b) => a.date.localeCompare(b.date));
  if (!state.logsByDate.has(today)) state.logsByDate.set(today, new Set());
  state.logsByDate.get(today).add(habitId);

  recomputeHabitStreak(habit);

  const { brokeStreak } = advanceOverallStreak(today);
  let leveledUp = addXp(XP_PER_CHECK);

  const activeCount = state.habits.filter(h => !h.archived).length;
  const doneToday = state.logsByDate.get(today).size;
  let hadPerfectDay = false;
  if (activeCount >= 3 && doneToday === activeCount) {
    hadPerfectDay = true;
    if (addXp(XP_PERFECT_DAY_BONUS)) leveledUp = true;
  }

  const hadComeback = wasBrokenBefore && state.overallStreak === FREEZE_EARNED_EVERY;

  await persistMeta();

  const unlocked = await evaluateAchievements({ hadPerfectDay, hadComeback, lastCheckHour: now.getHours() });

  renderAll();
  pulseHeroStreak();
  updateReminderHint();

  if (leveledUp) triggerLevelUp();
  for (const a of unlocked) showAchievementUnlock(a);
  broadcastLeaderboardUpdate();

  return { checked: true, brokeStreak };
}

async function useFreezeOnToday() {
  const today = localDateKey();
  if (state.freezesAvailable <= 0 || state.freezeAppliedDates.has(today)) return;
  state.freezesAvailable -= 1;
  state.freezesUsedTotal += 1;
  state.freezeAppliedDates.add(today);
  await persistMeta();
  const unlocked = await evaluateAchievements(buildAchievementContext());
  showToast('❄️ Freeze applied — today is protected, even if you don\u2019t check in.');
  renderAll();
  for (const a of unlocked) showAchievementUnlock(a);
}

async function persistMeta() {
  await Promise.all([
    DB.setMeta('xp', state.xp),
    DB.setMeta('level', state.level),
    DB.setMeta('overallStreak', state.overallStreak),
    DB.setMeta('overallLongest', state.overallLongest),
    DB.setMeta('lastActiveDate', state.lastActiveDate),
    DB.setMeta('freezesAvailable', state.freezesAvailable),
    DB.setMeta('freezesUsedTotal', state.freezesUsedTotal),
    DB.setMeta('freezeAppliedDates', [...state.freezeAppliedDates]),
  ]);
}

// ═════════════════════════════════════════════════════════════
// RENDERING
// ═════════════════════════════════════════════════════════════

function $(sel) { return document.querySelector(sel); }
function $$(sel) { return [...document.querySelectorAll(sel)]; }
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  return node;
}

function renderAll() {
  renderSidebar();
  renderHero();
  renderTodayGrid();
  renderHeatmap();
  renderAchievements();
  renderLeaderboard();
}

function renderSidebar() {
  const list = $('#habit-list');
  list.innerHTML = '';
  const today = localDateKey();
  for (const habit of state.habits) {
    const doneToday = state.logsByDate.get(today)?.has(habit.id);
    const row = el('li', {
      class: `habit-row${habit.id === state.selectedHabitId ? ' selected' : ''}`,
      draggable: 'true',
      'data-id': habit.id,
    }, [
      el('span', { class: 'drag-handle', html: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h.01M16 6h.01M8 12h.01M16 12h.01M8 18h.01M16 18h.01"/></svg>' }),
      el('span', { class: 'swatch', style: `background:${habit.color}` }),
      el('span', { class: 'name' }, habit.name),
      el('span', { class: 'mini-streak' }, `${habit.currentStreak > 0 ? '🔥' : ''}${habit.currentStreak}`),
    ]);
    row.addEventListener('click', (e) => {
      if (e.target.closest('.drag-handle')) return;
      state.selectedHabitId = habit.id;
      state.heatmapHabitId = habit.id;
      renderSidebar();
      renderHeatmap();
      syncHeatmapSelect();
      openHabitModal(habit);
    });
    bindDragEvents(row, habit.id);
    list.appendChild(row);
  }

  const level = state.level;
  $('#sidebar-level').textContent = level;
  $('#xp-current').textContent = `${state.xp} XP`;
  $('#xp-next').textContent = `${xpForLevel(level)} XP`;
  $('#xp-fill').style.width = `${Math.min(100, (state.xp / xpForLevel(level)) * 100)}%`;
}

function bindDragEvents(row, id) {
  row.addEventListener('dragstart', (e) => {
    row.classList.add('dragging');
    e.dataTransfer.setData('text/plain', id);
    e.dataTransfer.effectAllowed = 'move';
  });
  row.addEventListener('dragend', () => row.classList.remove('dragging'));
  row.addEventListener('dragover', (e) => {
    e.preventDefault();
    const rect = row.getBoundingClientRect();
    const isTop = e.clientY - rect.top < rect.height / 2;
    row.classList.toggle('drag-over-top', isTop);
    row.classList.toggle('drag-over-bottom', !isTop);
  });
  row.addEventListener('dragleave', () => row.classList.remove('drag-over-top', 'drag-over-bottom'));
  row.addEventListener('drop', (e) => {
    e.preventDefault();
    const draggedId = e.dataTransfer.getData('text/plain');
    const isTop = row.classList.contains('drag-over-top');
    row.classList.remove('drag-over-top', 'drag-over-bottom');
    if (draggedId === id) return;

    const ids = state.habits.map(h => h.id).filter(x => x !== draggedId);
    const targetIndex = ids.indexOf(id);
    ids.splice(isTop ? targetIndex : targetIndex + 1, 0, draggedId);
    reorderHabits(ids);
  });
}

function renderHero() {
  const flames = state.overallStreak;
  $('#hero-streak-num').textContent = flames;
  $('#today-date').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  const today = localDateKey();
  const doneToday = state.logsByDate.get(today)?.size > 0;
  const freezeToday = state.freezeAppliedDates.has(today);
  $('#hero-sub').textContent =
    flames === 0 ? 'Complete a habit today to start the fire.' :
    doneToday ? `Nice — today's locked in. Longest ever: ${state.overallLongest} days.` :
    freezeToday ? 'Today is protected by a freeze. Check in anyway to keep building!' :
    `Check in before the day ends to keep your ${flames}-day streak.`;

  $('#freeze-count').textContent = state.freezesAvailable;
  $('#freeze-label').textContent = `freeze${state.freezesAvailable === 1 ? '' : 's'}`;
  const freezeBtn = $('#use-freeze-btn');
  freezeBtn.disabled = state.freezesAvailable <= 0 || freezeToday || doneToday;
  freezeBtn.textContent = freezeToday ? 'Freeze active today' : 'Use a freeze on today';

  drawFlame(flameCanvasCtx, flames);
}

function renderTodayGrid() {
  const grid = $('#today-grid');
  grid.innerHTML = '';
  const today = localDateKey();

  if (state.habits.filter(h => !h.archived).length === 0) {
    grid.appendChild(el('div', { class: 'empty-state', html: `
      ${svgIcon('flame', { stroke: 'var(--ember)' })}
      <h3>No habits yet</h3>
      <p>Add your first habit and light the flame.</p>
    ` }));
    return;
  }

  for (const habit of state.habits.filter(h => !h.archived)) {
    const done = state.logsByDate.get(today)?.has(habit.id);
    const card = el('div', { class: `habit-card${done ? ' done' : ''}`, 'data-id': habit.id }, [
      el('div', { class: 'habit-card-top' }, [
        el('div', {}, [
          el('div', { class: 'habit-card-icon', style: `background:color-mix(in srgb, ${habit.color} 22%, transparent)`, html: svgIcon(habit.icon, { stroke: habit.color }) }),
        ]),
        el('button', {
          class: `check-btn${done ? ' checked' : ''}`,
          'aria-label': `Mark ${habit.name} ${done ? 'not done' : 'done'} for today`,
          onclick: async (e) => {
            e.stopPropagation();
            const btn = e.currentTarget;
            const result = await toggleToday(habit.id);
            const freshBtn = document.querySelector(`.habit-card[data-id="${habit.id}"] .check-btn`);
            if (result?.checked && freshBtn) {
              freshBtn.classList.add('bursting');
              setTimeout(() => freshBtn.classList.remove('bursting'), 600);
            }
          },
        }, [
          el('span', { class: 'ring' }),
          el('span', { html: '<svg viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' }),
        ]),
      ]),
      el('div', {}, [
        el('h3', { class: 'habit-card-name' }, habit.name),
        el('div', { class: 'habit-card-streak' }, `🔥 ${habit.currentStreak}-day streak · best ${habit.longestStreak}`),
      ]),
      el('div', { class: 'habit-card-actions' }, [
        el('button', { class: 'chip-btn', onclick: (e) => { e.stopPropagation(); state.heatmapHabitId = habit.id; syncHeatmapSelect(); renderHeatmap(); document.querySelector('.section:nth-of-type(2)')?.scrollIntoView({behavior:'smooth'}); } }, 'View history'),
        el('button', { class: 'chip-btn', onclick: (e) => { e.stopPropagation(); openHabitModal(habit); } }, 'Edit'),
      ]),
    ]);
    card.addEventListener('click', () => openHabitModal(habit));
    grid.appendChild(card);
  }
}

// ── Calendar heatmap (hand-built SVG, GitHub-contributions style) ──
function syncHeatmapSelect() {
  const select = $('#heatmap-habit-select');
  select.innerHTML = '';
  select.appendChild(el('option', { value: 'all' }, 'All habits'));
  for (const h of state.habits) select.appendChild(el('option', { value: h.id }, h.name));
  select.value = state.heatmapHabitId;
}

function renderHeatmap() {
  syncHeatmapSelect();
  const svg = $('#heatmap-svg');
  const cell = 12, gap = 3, colW = cell + gap;
  const totalDays = HEATMAP_WEEKS * 7;
  const today = new Date();
  const startOffset = today.getDay(); // align columns to weeks ending today

  const counts = [];
  let max = 1;
  for (let i = totalDays - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const key = localDateKey(d);
    let count;
    if (state.heatmapHabitId === 'all') count = state.logsByDate.get(key)?.size || 0;
    else count = state.logsByDate.get(key)?.has(state.heatmapHabitId) ? 1 : 0;
    counts.push({ key, count, date: d });
    if (count > max) max = count;
  }

  const width = HEATMAP_WEEKS * colW + 24;
  svg.setAttribute('width', width);
  svg.setAttribute('viewBox', `0 0 ${width} 120`);
  svg.innerHTML = '';

  const monthsSeen = new Set();
  counts.forEach((entry, idx) => {
    const dayOfWeek = entry.date.getDay();
    const daysFromStart = idx;
    const col = Math.floor((daysFromStart + startOffset) / 7);
    const x = col * colW + 20;
    const y = dayOfWeek * colW + 16;

    const intensity = entry.count === 0 ? 0 : Math.min(1, entry.count / Math.max(max, state.heatmapHabitId === 'all' ? state.habits.length || 1 : 1));
    const color = intensity === 0 ? 'var(--surface-2)' : intensityColor(intensity);

    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', x); rect.setAttribute('y', y);
    rect.setAttribute('width', cell); rect.setAttribute('height', cell);
    rect.setAttribute('rx', 3);
    rect.setAttribute('fill', color);
    rect.setAttribute('data-date', entry.key);
    rect.setAttribute('data-count', entry.count);
    rect.style.cursor = 'pointer';
    rect.addEventListener('mousemove', (e) => showHeatmapTooltip(e, entry));
    rect.addEventListener('mouseleave', hideHeatmapTooltip);
    svg.appendChild(rect);

    const monthKey = `${entry.date.getFullYear()}-${entry.date.getMonth()}`;
    if (dayOfWeek === 0 && !monthsSeen.has(monthKey)) {
      monthsSeen.add(monthKey);
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('x', x); label.setAttribute('y', 10);
      label.setAttribute('fill', 'var(--fg-faint)'); label.setAttribute('font-size', '9');
      label.setAttribute('font-family', 'JetBrains Mono, monospace');
      label.textContent = entry.date.toLocaleDateString(undefined, { month: 'short' });
      svg.appendChild(label);
    }
  });
}

function intensityColor(t) {
  // Interpolate ember -> gold as intensity rises, mixed with surface at low end.
  if (t < 0.34) return `color-mix(in srgb, var(--ember) 30%, var(--surface-2))`;
  if (t < 0.67) return `color-mix(in srgb, var(--ember) 65%, var(--surface-2))`;
  if (t < 0.95) return `var(--ember)`;
  return `var(--gold)`;
}

function showHeatmapTooltip(e, entry) {
  const tip = $('#heatmap-tooltip');
  const label = entry.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  tip.textContent = `${label} · ${entry.count} completion${entry.count === 1 ? '' : 's'}`;
  tip.style.left = `${e.clientX + 12}px`;
  tip.style.top = `${e.clientY + 12}px`;
  tip.classList.add('show');
}
function hideHeatmapTooltip() { $('#heatmap-tooltip').classList.remove('show'); }

function renderAchievements() {
  const grid = $('#badge-grid');
  grid.innerHTML = '';
  $('#achv-count').textContent = `${state.achievements.size} / ${ACHIEVEMENTS.length} unlocked`;
  for (const a of ACHIEVEMENTS) {
    const unlocked = state.achievements.has(a.id);
    grid.appendChild(el('div', { class: `badge${unlocked ? '' : ' locked'}`, title: a.desc }, [
      el('div', { html: badgeSvg(a.icon, a.colors[0], a.colors[1], !unlocked) }),
      el('div', { class: 'badge-name' }, a.name),
    ]));
  }
}

// ═════════════════════════════════════════════════════════════
// FLAME CANVAS — grows more intense as the streak grows
// ═════════════════════════════════════════════════════════════
const flameCanvas = document.getElementById('flame-canvas');
const flameCanvasCtx = flameCanvas.getContext('2d');
let flameFrame = 0;
let flameRAF = null;

function flameStageForStreak(streak) {
  if (streak <= 0) return 0;      // dim ember
  if (streak < 3) return 1;       // small flame
  if (streak < 7) return 2;       // steady flame
  if (streak < 30) return 3;      // bright flame
  return 4;                       // inferno
}

function drawFlame(ctx, streak) {
  const stage = flameStageForStreak(streak);
  const w = flameCanvas.width, h = flameCanvas.height;

  function frame() {
    flameFrame += 1;
    ctx.clearRect(0, 0, w, h);
    const t = flameFrame / 60;
    const cx = w / 2, baseY = h * 0.88;

    // Layered flickering flame built from three overlapping teardrop
    // shapes whose control points wobble with sine noise — cheap,
    // GPU-free, and reads as "alive" rather than a static PNG.
    const layers = stage === 0
      ? [{ scale: 0.35, hue: [80, 30], alpha: 0.55, speed: 1.4 }]
      : [
          { scale: 0.55 + stage * 0.06, hue: [0, 60], alpha: 0.9, speed: 1.1 },
          { scale: 0.72 + stage * 0.09, hue: [10, 40], alpha: 0.85, speed: 1.6 },
          { scale: 0.9 + stage * 0.12, hue: [30, 50], alpha: 0.75, speed: 2.1 },
        ];

    for (const [i, layer] of layers.entries()) {
      const wob = Math.sin(t * layer.speed + i) * 6 * (stage + 1) * 0.12;
      const wob2 = Math.cos(t * layer.speed * 1.3 + i) * 5 * (stage + 1) * 0.1;
      const height = h * 0.72 * layer.scale;
      const width = w * 0.5 * layer.scale;

      const grad = ctx.createLinearGradient(0, baseY, 0, baseY - height);
      grad.addColorStop(0, `hsla(${layer.hue[0]}, 100%, 50%, ${layer.alpha})`);
      grad.addColorStop(0.55, `hsla(${(layer.hue[0]+layer.hue[1])/2}, 100%, 55%, ${layer.alpha})`);
      grad.addColorStop(1, `hsla(${layer.hue[1]}, 100%, 70%, ${layer.alpha * 0.5})`);

      ctx.beginPath();
      ctx.moveTo(cx, baseY);
      ctx.bezierCurveTo(
        cx - width * 0.7 + wob, baseY - height * 0.35,
        cx - width * 0.25 + wob2, baseY - height * 0.85,
        cx, baseY - height
      );
      ctx.bezierCurveTo(
        cx + width * 0.25 - wob2, baseY - height * 0.85,
        cx + width * 0.7 - wob, baseY - height * 0.35,
        cx, baseY
      );
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // Spark particles at higher stages — small rising embers.
    if (stage >= 3) {
      for (let i = 0; i < stage * 2; i++) {
        const seed = i * 13.37;
        const py = baseY - ((t * 40 + seed * 20) % (h * 0.9));
        const px = cx + Math.sin(t * 2 + seed) * (w * 0.22);
        const alpha = 1 - (baseY - py) / (h * 0.9);
        ctx.beginPath();
        ctx.arc(px, py, 1.6, 0, Math.PI * 2);
        ctx.fillStyle = `hsla(40,100%,65%,${Math.max(0, alpha * 0.8)})`;
        ctx.fill();
      }
    }

    flameRAF = requestAnimationFrame(frame);
  }
  cancelAnimationFrame(flameRAF);
  frame();
}

function pulseHeroStreak() {
  const node = $('#hero-streak');
  node.classList.remove('pulse');
  void node.offsetWidth;
  node.classList.add('pulse');
}

// ═════════════════════════════════════════════════════════════
// LEVEL-UP CELEBRATION (confetti canvas + synthesized sound)
// ═════════════════════════════════════════════════════════════
function triggerLevelUp() {
  const overlay = $('#celebration-overlay');
  $('#celebration-level').textContent = state.level;
  $('#celebration-copy').textContent = `Level ${state.level} — ${xpForLevel(state.level)} XP to the next one.`;
  overlay.classList.add('show');
  runConfetti();
  playLevelUpSound();
}
$('#celebration-close').addEventListener('click', () => {
  $('#celebration-overlay').classList.remove('show');
  stopConfetti();
});

let confettiCtx, confettiParticles = [], confettiRAF = null;
function runConfetti() {
  const canvas = $('#confetti-canvas');
  canvas.width = window.innerWidth; canvas.height = window.innerHeight;
  confettiCtx = canvas.getContext('2d');
  confettiParticles = Array.from({ length: 140 }, () => ({
    x: canvas.width / 2 + (Math.random() - 0.5) * 200,
    y: canvas.height * 0.35 + (Math.random() - 0.5) * 60,
    vx: (Math.random() - 0.5) * 9,
    vy: Math.random() * -9 - 3,
    size: 4 + Math.random() * 5,
    color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
    rot: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.3,
    shape: Math.random() > 0.5 ? 'rect' : 'circle',
  }));
  const gravity = 0.28;
  function step() {
    confettiCtx.clearRect(0, 0, confettiCtx.canvas.width, confettiCtx.canvas.height);
    let alive = false;
    for (const p of confettiParticles) {
      p.vy += gravity; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      if (p.y < confettiCtx.canvas.height + 20) alive = true;
      confettiCtx.save();
      confettiCtx.translate(p.x, p.y);
      confettiCtx.rotate(p.rot);
      confettiCtx.fillStyle = p.color;
      if (p.shape === 'rect') confettiCtx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      else { confettiCtx.beginPath(); confettiCtx.arc(0, 0, p.size / 2, 0, Math.PI * 2); confettiCtx.fill(); }
      confettiCtx.restore();
    }
    if (alive) confettiRAF = requestAnimationFrame(step);
  }
  step();
}
function stopConfetti() { cancelAnimationFrame(confettiRAF); }

// Tiny synthesized "level up" chime — no external audio asset needed.
function playLevelUpSound() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6 arpeggio
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.09;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start); osc.stop(start + 0.4);
    });
  } catch (_) { /* audio not available — silently skip */ }
}

// ── Achievement unlock toast ──────────────────────────────────
function showAchievementUnlock(achievement) {
  const toast = $('#unlock-toast');
  $('#unlock-toast-icon').innerHTML = badgeSvg(achievement.icon, achievement.colors[0], achievement.colors[1], false);
  $('#unlock-toast-name').textContent = achievement.name;
  $('#unlock-toast-desc').textContent = achievement.desc;
  toast.classList.add('show');
  clearTimeout(showAchievementUnlock._t);
  showAchievementUnlock._t = setTimeout(() => toast.classList.remove('show'), 3800);
}

function showToast(msg) {
  const stack = $('#toast-stack');
  const t = el('div', { class: 'toast' }, msg);
  stack.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 400); }, 4000);
}

// ═════════════════════════════════════════════════════════════
// MODALS — add/edit habit, notifications, share
// ═════════════════════════════════════════════════════════════
function buildIconPicker() {
  const row = $('#icon-row');
  row.innerHTML = '';
  for (const key of HABIT_ICON_CHOICES) {
    const btn = el('button', { type: 'button', class: 'icon-choice', 'data-icon': key, html: svgIcon(key) });
    btn.addEventListener('click', () => {
      $$('.icon-choice').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    });
    row.appendChild(btn);
  }
}
function buildSwatchPicker() {
  const row = $('#swatch-row');
  row.innerHTML = '';
  for (const color of PALETTE) {
    const btn = el('button', { type: 'button', class: 'swatch-choice', style: `background:${color}`, 'data-color': color });
    btn.addEventListener('click', () => {
      $$('.swatch-choice').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    });
    row.appendChild(btn);
  }
}

function openHabitModal(habit = null) {
  $('#habit-modal-title').textContent = habit ? 'Edit habit' : 'New habit';
  $('#habit-name').value = habit?.name || '';
  $('#habit-id').value = habit?.id || '';
  $('#delete-habit').style.display = habit ? 'inline-flex' : 'none';

  $$('.icon-choice').forEach(b => b.classList.toggle('active', b.dataset.icon === (habit?.icon || 'flame')));
  if (!habit) $('.icon-choice[data-icon="flame"]')?.classList.add('active');
  $$('.swatch-choice').forEach(b => b.classList.toggle('active', b.dataset.color === (habit?.color || PALETTE[0])));
  if (!habit) $('.swatch-choice')?.classList.add('active');

  $('#habit-modal-scrim').classList.add('show');
  setTimeout(() => $('#habit-name').focus(), 50);
}
function closeHabitModal() { $('#habit-modal-scrim').classList.remove('show'); }

$('#open-add-habit').addEventListener('click', () => openHabitModal());
$('#cancel-habit').addEventListener('click', closeHabitModal);
$('#habit-modal-scrim').addEventListener('click', (e) => { if (e.target.id === 'habit-modal-scrim') closeHabitModal(); });

$('#habit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#habit-name').value.trim();
  if (!name) return;
  const icon = $('.icon-choice.active')?.dataset.icon || 'flame';
  const color = $('.swatch-choice.active')?.dataset.color || PALETTE[0];
  const id = $('#habit-id').value;
  if (id) await updateHabit(id, { name, icon, color });
  else await createHabit(name, icon, color);
  closeHabitModal();
});

$('#delete-habit').addEventListener('click', async () => {
  const id = $('#habit-id').value;
  if (!id) return;
  if (confirm('Delete this habit and all of its history? This can\u2019t be undone.')) {
    await deleteHabitById(id);
    closeHabitModal();
  }
});

$('#use-freeze-btn').addEventListener('click', useFreezeOnToday);

// ── Notifications modal ──────────────────────────────────────
$('#open-notify').addEventListener('click', () => {
  $('#notify-modal-scrim').classList.add('show');
  refreshNotifyStatus();
});
$('#close-notify').addEventListener('click', () => $('#notify-modal-scrim').classList.remove('show'));
$('#notify-modal-scrim').addEventListener('click', (e) => { if (e.target.id === 'notify-modal-scrim') e.currentTarget.classList.remove('show'); });

function refreshNotifyStatus() {
  const status = $('#notify-status');
  if (!('Notification' in window)) { status.textContent = 'Notifications aren\u2019t supported in this browser.'; return; }
  if (Notification.permission === 'granted') status.textContent = '✅ Notifications are enabled.';
  else if (Notification.permission === 'denied') status.textContent = '🚫 Notifications are blocked — enable them in your browser\u2019s site settings.';
  else status.textContent = 'Notifications aren\u2019t enabled yet.';
}

$('#enable-notify').addEventListener('click', async () => {
  if (!('Notification' in window)) return showToast('This browser doesn\u2019t support notifications.');
  const perm = await Notification.requestPermission();
  refreshNotifyStatus();
  if (perm === 'granted') {
    await DB.setMeta('reminderEnabled', true);
    await DB.setMeta('reminderTime', $('#reminder-time').value || '20:00');
    scheduleReminderIfEnabled();
    showToast('Reminders are on. We\u2019ll nudge you before the day resets.');
    tryRegisterPeriodicSync();
  }
});

// setTimeout-based scheduler for while the tab is open — reschedules
// itself daily. See sw.js for the closed-tab story (Push API / periodic
// background sync, both documented there since a real deployment needs
// a backend to drive them).
let reminderTimeoutId = null;
async function scheduleReminderIfEnabled() {
  clearTimeout(reminderTimeoutId);
  const enabled = await DB.getMeta('reminderEnabled', false);
  if (!enabled || Notification.permission !== 'granted') return;
  const timeStr = await DB.getMeta('reminderTime', '20:00');
  const [hh, mm] = timeStr.split(':').map(Number);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh || 20, mm || 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  const ms = next - now;
  reminderTimeoutId = setTimeout(async () => {
    const today = localDateKey();
    const doneToday = state.logsByDate.get(today)?.size > 0;
    if (!doneToday) {
      const reg = await navigator.serviceWorker?.getRegistration();
      const title = '🔥 Keep your streak alive';
      const body = `${state.overallStreak}-day streak on the line — check in before today ends.`;
      if (reg) reg.showNotification(title, { body, tag: 'streakr-checkin', renotify: true });
      else new Notification(title, { body });
    }
    scheduleReminderIfEnabled(); // reschedule for tomorrow
  }, ms);
}

async function updateReminderHint() {
  const habitsLeft = state.habits.filter(h => !h.archived && !state.logsByDate.get(localDateKey())?.has(h.id));
  const text = habitsLeft.length === 0
    ? 'Everything\u2019s checked in today. 🔥'
    : `${habitsLeft.length} habit${habitsLeft.length === 1 ? '' : 's'} left today: ${habitsLeft.map(h => h.name).join(', ')}`;
  navigator.serviceWorker?.controller?.postMessage({ type: 'SET_REMINDER_HINT', text });
}

async function tryRegisterPeriodicSync() {
  try {
    const reg = await navigator.serviceWorker.ready;
    if ('periodicSync' in reg) {
      const status = await navigator.permissions?.query({ name: 'periodic-background-sync' }).catch(() => null);
      if (status?.state === 'granted') {
        await reg.periodicSync.register('streakr-daily-checkin', { minInterval: 20 * 60 * 60 * 1000 });
      }
    }
  } catch (_) { /* progressive enhancement only — safe to ignore */ }
}

// ── Share card (canvas-rendered, client-side only) ───────────
$('#open-share').addEventListener('click', () => {
  $('#share-modal-scrim').classList.add('show');
  drawShareCard();
});
$('#close-share').addEventListener('click', () => $('#share-modal-scrim').classList.remove('show'));
$('#share-modal-scrim').addEventListener('click', (e) => { if (e.target.id === 'share-modal-scrim') e.currentTarget.classList.remove('show'); });

function drawShareCard() {
  const canvas = $('#share-canvas');
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#1C1815'); bg.addColorStop(1, '#0D0B09');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);

  const glow = ctx.createRadialGradient(w * 0.5, h * 0.28, 40, w * 0.5, h * 0.28, 480);
  glow.addColorStop(0, 'rgba(255,107,53,0.35)'); glow.addColorStop(1, 'rgba(255,107,53,0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);

  // Flame glyph
  ctx.save();
  ctx.translate(w / 2, h * 0.30);
  const grad = ctx.createLinearGradient(0, 140, 0, -180);
  grad.addColorStop(0, '#E8491E'); grad.addColorStop(0.5, '#FF6B35'); grad.addColorStop(1, '#FFD27A');
  ctx.beginPath();
  ctx.moveTo(0, 140);
  ctx.bezierCurveTo(-130, 40, -60, -80, 0, -180);
  ctx.bezierCurveTo(60, -80, 130, 40, 0, 140);
  ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();
  ctx.restore();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#F5EFE6';
  ctx.font = '700 150px "JetBrains Mono", monospace';
  ctx.fillText(String(state.overallStreak), w / 2, h * 0.52);
  ctx.font = '600 34px Inter, sans-serif';
  ctx.fillStyle = '#B8AC9C';
  ctx.fillText('DAY STREAK', w / 2, h * 0.56);

  // Stat row
  const stats = [
    [`${state.level}`, 'LEVEL'],
    [`${state.xp + (state.level > 1 ? '' : '')}`.split('.')[0], 'XP'],
    [`${state.achievements.size}`, 'BADGES'],
  ];
  const statY = h * 0.68;
  const spacing = w / (stats.length + 1);
  stats.forEach(([val, label], i) => {
    const x = spacing * (i + 1);
    ctx.font = '700 46px "JetBrains Mono", monospace';
    ctx.fillStyle = '#FFB627';
    ctx.fillText(val, x, statY);
    ctx.font = '600 20px Inter, sans-serif';
    ctx.fillStyle = '#8A8178';
    ctx.fillText(label, x, statY + 34);
  });

  ctx.font = '800 40px Fraunces, serif';
  ctx.fillStyle = '#F5EFE6';
  ctx.fillText('streakr', w / 2, h * 0.92);
  ctx.font = '500 22px Inter, sans-serif';
  ctx.fillStyle = '#7C7166';
  ctx.fillText(new Date().toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }), w / 2, h * 0.955);
}

$('#download-share').addEventListener('click', () => {
  const canvas = $('#share-canvas');
  const link = document.createElement('a');
  link.download = `streakr-${state.overallStreak}-day-streak.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
});

// ═════════════════════════════════════════════════════════════
// OPTIONAL BACKEND SYNC / LEADERBOARD
// ═════════════════════════════════════════════════════════════
/**
 * This demo ships a fully working leaderboard using BroadcastChannel,
 * which genuinely syncs in real time across every open tab of this
 * app on this device — the same publish/subscribe shape a real
 * backend would use, just scoped to "this browser" instead of "the
 * internet." Swapping in a real backend means replacing ONLY this
 * section; nothing else in the app needs to change, because the rest
 * of the app already treats IndexedDB as the source of truth and
 * treats this module as a one-way broadcaster of a derived summary.
 *
 * To wire up Supabase realtime instead:
 *   const channel = supabase.channel('leaderboard')
 *     .on('postgres_changes', { event: '*', schema: 'public', table: 'scores' },
 *         (payload) => mergeLeaderboardRow(payload.new))
 *     .subscribe();
 *   // and on broadcastLeaderboardUpdate(), instead of postMessage:
 *   await supabase.from('scores').upsert({ user_id, xp: state.xp, streak: state.overallStreak });
 *
 * Firebase's onSnapshot() on a `scores` collection is a drop-in
 * equivalent to the `.on('postgres_changes', …)` subscription above.
 */
const LB_CHANNEL_NAME = 'streakr-leaderboard-v1';
const bc = 'BroadcastChannel' in window ? new BroadcastChannel(LB_CHANNEL_NAME) : null;
let myLbId = null;
let leaderboardRows = new Map();

// A few illustrative demo rivals so the leaderboard doesn't look empty
// on a first, single-tab run — clearly not real users.
const DEMO_RIVALS = [
  { name: 'Amara', xp: 640, streak: 12 },
  { name: 'Devon', xp: 410, streak: 6 },
  { name: 'Priya', xp: 890, streak: 21 },
];

async function startLeaderboardSync() {
  myLbId = await DB.getMeta('lbId', null);
  if (!myLbId) { myLbId = uid(); await DB.setMeta('lbId', myLbId); }
  for (const rival of DEMO_RIVALS) {
    leaderboardRows.set(rival.name, { ...rival, id: rival.name, isDemo: true });
  }
  leaderboardRows.set(myLbId, { id: myLbId, name: 'You', xp: state.xp + (state.level - 1) * 999, streak: state.overallStreak, isMe: true });
  renderLeaderboard();

  bc?.addEventListener('message', (e) => {
    const row = e.data;
    if (!row || row.id === myLbId) return;
    leaderboardRows.set(row.id, row);
    renderLeaderboard();
  });
  broadcastLeaderboardUpdate();
}

function broadcastLeaderboardUpdate() {
  if (!myLbId) return;
  const totalXp = state.xp + sumXpFromPastLevels();
  const row = { id: myLbId, name: 'You', xp: totalXp, streak: state.overallStreak, isMe: true };
  leaderboardRows.set(myLbId, row);
  bc?.postMessage(row);
  renderLeaderboard();
}
function sumXpFromPastLevels() {
  let sum = 0;
  for (let l = 1; l < state.level; l++) sum += xpForLevel(l);
  return sum;
}

function renderLeaderboard() {
  const board = $('#leaderboard');
  board.innerHTML = '';
  const rows = [...leaderboardRows.values()].sort((a, b) => b.xp - a.xp);
  rows.forEach((row, i) => {
    board.appendChild(el('div', { class: `lb-row${row.isMe ? ' me' : ''}` }, [
      el('span', { class: 'rank' }, `#${i + 1}`),
      el('span', { class: 'lb-name' }, row.isMe ? 'You' : row.name),
      el('span', { class: 'lb-xp' }, `${row.xp} XP · 🔥${row.streak}`),
    ]));
  });
  board.appendChild(el('div', { class: 'lb-note' }, 'Demo leaderboard: syncs live across open tabs via BroadcastChannel. Swap in Supabase/Firebase realtime to sync across devices — see comment in script.js.'));
}

// ═════════════════════════════════════════════════════════════
// THEME
// ═════════════════════════════════════════════════════════════
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const icon = $('#theme-icon');
  icon.innerHTML = theme === 'light'
    ? '<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4 6.8 6.8 0 0 0 20 14.5Z"/>'
    : '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.5 12H2.3M21.7 12h-2.2M6 6l-1.5-1.5M19.5 19.5 18 18M18 6l1.8-1.8M4.5 19.5 6 18" stroke-linecap="round"/>';
}
$('#theme-toggle').addEventListener('click', async () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  applyTheme(state.theme);
  await DB.setMeta('theme', state.theme);
});

// ═════════════════════════════════════════════════════════════
// MOBILE SIDEBAR + MISC GLOBAL EVENTS
// ═════════════════════════════════════════════════════════════
function bindGlobalEvents() {
  $('#open-sidebar')?.addEventListener('click', () => {
    $('#sidebar').classList.add('open');
    $('#sidebar-scrim').classList.add('show');
  });
  $('#sidebar-scrim')?.addEventListener('click', () => {
    $('#sidebar').classList.remove('open');
    $('#sidebar-scrim').classList.remove('show');
  });
  $('#heatmap-habit-select')?.addEventListener('change', (e) => {
    state.heatmapHabitId = e.target.value;
    renderHeatmap();
  });
  // Midnight rollover watchdog: if the tab stays open across a date
  // change, re-evaluate the overall streak so the UI never shows a
  // stale "today" after midnight.
  let lastKnownDate = localDateKey();
  setInterval(() => {
    const now = localDateKey();
    if (now !== lastKnownDate) {
      lastKnownDate = now;
      evaluateOverallStreakOnLoad();
      renderAll();
    }
  }, 60 * 1000);
}

// ═════════════════════════════════════════════════════════════
// SERVICE WORKER REGISTRATION
// ═════════════════════════════════════════════════════════════
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('Streakr: service worker registration failed (offline caching disabled).', err);
    });
  });
}

// ── Go ────────────────────────────────────────────────────────
boot();