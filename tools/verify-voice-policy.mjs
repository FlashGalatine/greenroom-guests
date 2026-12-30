// Verify operator intent against the real bridge and discord.js with a
// disposable Streamer.bot peer, local REST endpoint and simulated gateway.
export async function verifyVoicePolicy({ rig, DF, mockDiscord, check, until, nap }) {
  const { GUILD, ME, VIEW, CONNECT, SPEAK, userOf, memberOf, vstate, chan } = DF;
  const target = (channelId) => ({ serverId: GUILD, channelId });
  const timing = { notReadyMs: 0, stallWarnMs: 0, stallLostMs: 0, scheduleTickMs: 60000, backoffMs: [300] };
  const token = 'AAAAAAAAAAAAAAAAAAAAAAAA.BBBBBB.CCCCCCCCCCCCCCCCCCCCCCCCCCC';
  const days = (start, end) => Array.from({ length: 7 }, (_, i) => ({ on: i === 0, start, end }));
  async function run(opts, exercise) {
    const where = { 2001: '910', 2002: '912', [ME]: '910', ...opts.where };
    const guild = () => ({
      id: GUILD, name: 'Mock Guild', icon: null, owner_id: '2000', afk_timeout: 300, verification_level: 0, default_message_notifications: 0, explicit_content_filter: 0,
      roles: [{ id: GUILD, name: '@everyone', permissions: String(VIEW | CONNECT | SPEAK), position: 0, color: 0, hoist: false, managed: false, mentionable: false }],
      emojis: [], features: [], mfa_level: 0, system_channel_id: null, premium_tier: 0, premium_subscription_count: 0, preferred_locale: 'en-US', nsfw_level: 0,
      large: false, unavailable: false, member_count: 3, joined_at: '2020-01-01T00:00:00.000000+00:00', threads: [], stage_instances: [], guild_scheduled_events: [], presences: [],
      channels: [chan('910', 2, 'main', 0), chan('914', 2, 'second', 1), chan('912', 13, 'stage', 2), chan('916', 2, 'capped', 3, [], 2)],
      members: [{ ...memberOf(ME, 'mockbot', { bot: true }), communication_disabled_until: opts.timeout || null }, memberOf('2001', 'Alice'), memberOf('2002', 'Bob'), memberOf('2003', 'Carol')],
      voice_states: Object.entries(where).filter(([, c]) => c).map(([u, c]) => vstate(u, c)),
    });
    const md = await mockDiscord({ guild, users: opts.users,
      channels: { 919: chan('919', 2, 'late', 4), 920: chan('920', 2, 'delayed', 5), 921: chan('921', 2, 'slow', 6) } });
    md.restDelay = { '/channels/': 900, '/users/': 200 };
    let t;
    try {
      t = await rig({
        cfgText: JSON.stringify({ current: target('910'), favorites: [{ id: 'slow', name: 'Slow', ...target('920') }],
          settings: opts.days ? { schedule: { enabled: true, days: opts.days } } : {} }),
        tokData: JSON.stringify({ botToken: token, enabled: true }),
        env: { TZ: 'America/New_York', DISCORD_BRIDGE_API: md.api, GREENROOM_TIMING: JSON.stringify({ ...timing, connectReadMs: opts.connectReadMs || 0 }),
          GREENROOM_NOW: opts.now || '2026-03-08T06:55:00Z' },
      });
      if (!await until(() => t.last?.connected, 8000)) throw new Error('Mock login did not finish: ' + t.out.slice(-420));
      const joins = () => md.ops4.filter((op) => op.channel_id);
      const tick = async (now, advance = true) => {
        t.cmd('test-clock', JSON.stringify({ now, tick: advance }));
        if (!await until(() => t.out.includes(now), 2500)) throw new Error('Clock command missing');
        await nap(240);
      };
      await exercise({ t, md, where, joins, tick });
    } finally {
      if (t) { t.close(); t.sb.child.kill(); }
      await md.close();
    }
  }

  // An enabled token must not start the Discord client before a successful
  // subscription to the selected instance, even if the socket itself is open.
  for (const config of [{ GREENROOM_INSTANCE: 'Wrong profile' }, { refuse: true }]) {
    const md = await mockDiscord({ guild: () => ({ id: GUILD, members: [memberOf(ME, 'mockbot', { bot: true })] }) });
    let t;
    try {
      t = await rig({ noWait: true, tokData: JSON.stringify({ botToken: token, enabled: true }),
        env: { DISCORD_BRIDGE_API: md.api, ...(config.refuse ? {} : config) }, refuseSubscription: config.refuse });
      const closed = await until(() => config.refuse ? /refused the Subscribe/.test(t.out) : /Unexpected Streamer.bot/.test(t.out), 4000);
      await nap(300);
      check('GRN-246: ' + (config.refuse ? 'refused subscription' : 'wrong name') + ' blocks automatic Discord login',
        closed && !md.gatewayHits && !md.identifies && !t.got.length);
    } finally {
      if (t) { t.close(); t.sb.child.kill(); }
      await md.close();
    }
  }

  await run({ days: days('02:30', '04:00') }, async ({ t, joins, tick }) => {
    const before = t.last.schedule;
    await tick('2026-03-08T07:00:00Z');
    const opened = await until(() => t.last.schedule.open && t.last.schedule.held && joins().length, 3000);
    await tick('2026-03-08T07:30:00Z');
    await tick('2026-03-08T08:00:00Z');
    check('GRN-247: spring announcement, one actual join at the gap edge and a hold past closing',
      !before.open && before.nextStart === Date.parse('2026-03-08T07:00:00Z') && opened &&
      !t.last.schedule.open && t.last.schedule.held && joins().length === 1);
  });
  await run({ days: days('02:30', '02:45') }, async ({ t, joins, tick }) => {
    const before = t.last.schedule;
    await tick('2026-03-08T07:00:00Z');
    await tick('2026-03-08T07:35:00Z');
    check('GRN-247: a wholly skipped interval never joins and points to the next real opening',
      before.nextStart === Date.parse('2026-03-15T06:30:00Z') && !t.last.schedule.open && !joins().length);
  });
  await run({ days: days('01:15', '01:45'), now: '2026-11-01T04:50:00Z' }, async ({ t, joins, tick }) => {
    const before = t.last.schedule;
    await tick('2026-11-01T05:15:00Z');
    const first = await until(() => t.last.schedule.open && joins().length, 2500);
    t.cmd('leave');
    const left = await until(() => !t.last.schedule.held && !t.last.channelId, 2500);
    await tick('2026-11-01T05:45:00Z');
    await tick('2026-11-01T06:20:00Z');
    check('GRN-247: fall opens once and manual Leave wins through the entire repeated hour',
      before.nextStart === Date.parse('2026-11-01T05:15:00Z') && first && left &&
      !t.last.schedule.open && !t.last.schedule.held && joins().length === 1);
    await tick('2026-11-08T06:16:00Z', false);
    t.cmd('leave');
    await tick('2026-11-08T06:17:00Z');
    check('GRN-247: a Leave in the next window before its first timer tick is still respected',
      t.last.schedule.open && !t.last.schedule.held && joins().length === 1);
  });
  const overnight = days('23:30', '01:00');
  overnight[1] = { on: true, start: '01:00', end: '02:00' };
  await run({ days: overnight, now: '2026-03-16T03:00:00Z' }, async ({ t, joins, tick }) => {
    const first = t.last.schedule.nextStart;
    await tick('2026-03-16T03:30:00Z');
    await until(() => joins().length, 2000);
    t.cmd('leave');
    await tick('2026-03-16T04:30:00Z');
    const next = t.last.schedule.nextStart;
    const left = !t.last.schedule.held && t.last.schedule.open && joins().length === 1;
    await tick('2026-03-16T05:00:00Z');
    check('GRN-247: a normal overnight span honors Leave until its adjacent window begins',
      first === Date.parse('2026-03-16T03:30:00Z') && left && next === Date.parse('2026-03-16T05:00:00Z') &&
      await until(() => joins().length === 2 && t.last.schedule.held, 2500));
  });
  await run({ days: days('12:00', '13:00'), connectReadMs: 600 }, async ({ t, md, joins, tick }) => {
    const identities = md.identifies;
    t.cmd('connect');
    const reading = await until(() => t.out.includes('command: connect'), 2000);
    t.cmd('leave');
    const left = await until(() => t.out.includes('command: leave'), 2000);
    const loggedIn = await until(() => md.identifies > identities && t.last.connected, 6500);
    await nap(900);
    check('C38: Leave during Connect allows login but does not resume a voice session',
      reading && left && loggedIn && !t.last.schedule.open && !t.last.schedule.held && !t.last.channelId && !joins().length);
    t.cmd('connect');
    check('C38: a later explicit Connect can join outside the schedule after Leave',
      await until(() => md.identifies > identities + 1 && t.last.channelId === '910' && t.last.schedule.held, 6500) &&
      joins().length === 1);
    t.cmd('leave');
    const released = await until(() => !t.last.channelId && !t.last.schedule.held, 2500);
    await tick('2026-03-08T16:00:00Z');
    check('C38: the next scheduled window still opens after Leave',
      released && await until(() => t.last.schedule.open && t.last.channelId === '910' && joins().length === 2, 3500));
    const beforeReset = md.identifies;
    t.cmd('connect');
    t.cmd('reset-auth');
    await nap(1500);
    check('C38: Reset auth supersedes a delayed Connect entirely',
      !t.last.connected && !t.last.schedule.held && md.identifies === beforeReset && joins().length === 2);
  });
  await run({}, async ({ t, md, joins }) => {
    const use = async (id, cmd, value = '') => {
      t.cmd('set-current', JSON.stringify(target(id)));
      const pending = await until(() => md.channelRequests.includes(id), 3000);
      t.cmd(cmd, value);
      await nap(1300);
      return pending && t.last.current?.channelId === '910' && !joins().some((d) => d.channel_id === id);
    };
    check('C36: an older USE cannot undo Leave', await use('919', 'leave') && !t.last.channelId && !t.last.schedule.held);
    check('C36: removing the last matching favorite cancels a pending USE', await use('920', 'favorite-remove', '{"id":"slow"}') &&
      !t.last.favorites.some((f) => f.id === 'slow'));
    check('C37: Connect discards a target check from the previous Discord client', await use('921', 'connect') &&
      await until(() => md.identifies > 1 && t.last.channelId === '910', 3500));
  });
  await run({}, async ({ t, md, where }) => {
    await until(() => t.last.channelId === '910', 2500);
    t.cmd('test-voice', JSON.stringify({ do: 'state', status: 'ready' }));
    where[ME] = '912';
    md.dispatchAll('VOICE_STATE_UPDATE', vstate(ME, '912'));
    const moved = await until(() => t.last.channelId === '912', 3000);
    const from = t.got.length;
    md.dropAll(4007);
    const reidentified = await until(() => md.identifies > 1 && t.got.length > from && t.last.connected, 10000);
    await nap(600);
    check('C40: a re-identify cannot seed a Stage roster', moved && reidentified &&
      t.last.channelId === '912' && t.got.slice(from).every((p) => !Object.keys(p.users).length));
  });
  const ids = Array.from({ length: 31 }, (_, i) => String(3100 + i));
  await run({ where: Object.fromEntries(ids.map((i) => [i, '910'])),
    users: Object.fromEntries(ids.map((i) => [i, userOf(i, 'Visitor' + i)])) }, async ({ t, md }) => {
    const departed = ids.at(-1);
    md.dispatchAll('VOICE_STATE_UPDATE', vstate(departed, null));
    const complete = await until(() => ids.slice(0, -1).every((i) => t.last.users[i]?.username === 'Visitor' + i), 6000);
    check('Review 15: guest lookups drain past 25 and skip a departed guest', complete && !t.last.users[departed],
      String(Object.keys(t.last.users).length) + ' total rows');
  });
  await run({ timeout: new Date(Date.now() + 60000).toISOString() }, async ({ t, md, joins }) => {
    const waiting = await until(() => !!t.last.rpc.error, 2000) && !t.last.currentRefused && !joins().length;
    md.dispatchAll('GUILD_MEMBER_UPDATE', { ...memberOf(ME, 'mockbot', { bot: true }),
      guild_id: GUILD, communication_disabled_until: null });
    check('C41: a timed out bot retries after the timeout lifts', waiting &&
      await until(() => joins().length === 1 && t.last.channelId === '910', 4000));
  });
}
