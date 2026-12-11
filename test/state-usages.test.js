'use strict';

// getStateUsages: where pi-agent uses states, for admin (common.supportedMessages.stateUsages). The write permissions
// as patterns that match exactly what the guard allows, the jobs, the watches, the scheduled writes and the messengers;
// the filter by ids; and the message through the real main.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startAgent, stopAgent, waitFor, NAMESPACE } = require('./helpers/agent-harness');
const { collectStateUsages, filterStateUsages, patternToRegExp, scopeUsageIds } = require('../lib/state-usages');
const { parseWriteRules, parseAllowlist, isWriteAllowed } = require('../lib/guard');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pi-agent-usages-'));
const faux = () => import('@earendil-works/pi-ai/providers/faux');

const INSTANCE = `system.adapter.${NAMESPACE}`;
const SETTINGS = `#tab-instances/config/${INSTANCE}`;
const CHAT = '#tab-pi-agent-0';
const NOW = Date.UTC(2026, 11, 11, 12, 0);

/** Whether a usage covers an ID, the way admin reads it. */
const covers = (usage, id) => (usage.pattern ? patternToRegExp(usage.id).test(id) : usage.id === id);

/** The usages of one ID. */
const of = (usages, id) => usages.filter(u => u.id === id);

const IDS = [
    'hm-rpc.0',
    'hm-rpc.0.x',
    'hm-rpc.01',
    'hm-rpc.01.x',
    'hm-rpc.0x',
    'hm-rpc.0.Wohnzimmer',
    'hm-rpc.0.Wohnzimmer.Licht.STATE',
    'hm-rpc.0.WohnzimmerX.STATE',
    'zigbee.0.door.lock',
    'zigbee.0.door.lock2',
    'zigbee.0.lock',
    'zigbee.1.door.lock',
    'a+b(c).0.s',
    'aab(c).0.s',
    '/xyz/i',
    '/x/i',
    'XYZ',
    'javascript.0.agent',
    'javascript.0.agents',
    'a/b',
];

test('a scope of the table matches in admin exactly the IDs the guard allows', () => {
    for (const scope of [
        'hm-rpc.0',
        'hm-rpc.0.Wohnzimmer',
        'zigbee.0.*.lock',
        'a+b(c).0',
        '/x*/i',
        ' javascript.0.agent ',
    ]) {
        const { allow } = parseWriteRules([{ scope, write: true }]);
        const usages = scopeUsageIds(scope);
        for (const id of IDS) {
            assert.equal(
                usages.some(u => covers(u, id)),
                isWriteAllowed(id, allow),
                `scope "${scope}", id ${id}`,
            );
        }
    }
    assert.deepEqual(scopeUsageIds('hm-rpc.0'), [{ id: 'hm-rpc.0' }, { id: 'hm-rpc.0.*', pattern: true }]);
    assert.deepEqual(scopeUsageIds('zigbee.0.*.lock'), [{ id: 'zigbee.0.*.lock', pattern: true }]);
    assert.deepEqual(scopeUsageIds('  '), []);
});

test('write permissions: rows with "Write allowed", the regular expressions as the guard compiles them', () => {
    const config = {
        writeRules: [
            { scope: 'hm-rpc.0.Wohnzimmer', write: true, confirm: false },
            { scope: 'zigbee.0.*.lock', write: true, confirm: true },
            { scope: 'sonos.0', write: false, confirm: true, restart: true },
            { scope: '', write: true },
        ],
        writeAllow: '^hm-rpc\\.0\\.Kueche\\.\n# a comment\n[broken\n  lamp  \na/b',
        confirmRequired: '\\.lock$',
    };
    const usages = collectStateUsages({ namespace: NAMESPACE, config, lang: 'en' });

    assert.deepEqual(of(usages, 'hm-rpc.0.Wohnzimmer.*'), [
        {
            id: 'hm-rpc.0.Wohnzimmer.*',
            pattern: true,
            access: ['write'],
            where: ['Write permissions', 'hm-rpc.0.Wohnzimmer'],
            objectId: INSTANCE,
            link: SETTINGS,
        },
    ]);
    assert.equal(of(usages, 'hm-rpc.0.Wohnzimmer').length, 1, 'the scope itself');
    assert.deepEqual(of(usages, 'zigbee.0.*.lock')[0].where, [
        'Write permissions',
        'zigbee.0.*.lock',
        'Confirmation required',
    ]);
    assert.ok(!usages.some(u => u.id.startsWith('sonos')), 'a row without "Write allowed" allows nothing');

    // the lines: unanchored, without flags, comments and broken lines left out - like at the start of the instance
    const lines = usages.filter(u => u.where[1] === 'Write allowlist');
    assert.deepEqual(
        lines.map(u => [u.id, u.where[2]]),
        [
            ['/^hm-rpc\\.0\\.Kueche\\./', '^hm-rpc\\.0\\.Kueche\\.'],
            ['/lamp/', 'lamp'],
            ['/a\\/b/', 'a/b'],
        ],
    );
    const allow = parseAllowlist(config.writeAllow);
    for (const id of [...IDS, 'hm-rpc.0.Kueche.Licht', 'zigbee.0.lamp.on', 'x.hm-rpc.0.Kueche.y']) {
        assert.equal(
            lines.some(u => covers(u, id)),
            isWriteAllowed(id, allow),
            id,
        );
    }
    assert.deepEqual(of(usages, '/\\.lock$/')[0].where, ['Write permissions', 'Confirmation required', '\\.lock$']);
    assert.ok(
        usages.every(u => u.active === undefined),
        'all of them act',
    );

    // in simulation mode nothing is written; the texts in the language of the request
    const simulated = collectStateUsages({ namespace: NAMESPACE, config, dryRun: true, lang: 'de' });
    assert.ok(simulated.every(u => u.active === false));
    assert.deepEqual(of(simulated, 'zigbee.0.*.lock')[0].where, [
        'Schreibrechte',
        'zigbee.0.*.lock',
        'Bestätigung erforderlich',
    ]);
    assert.equal(of(simulated, '/lamp/')[0].where[1], 'Schreib-Freigabeliste');
});

test('jobs: the states of their triggers and the state they speak on; paused or ended ones do not act', () => {
    const jobs = [
        {
            id: 'j1',
            name: 'Vacation',
            until: NOW + 3_600_000,
            paused: false,
            triggers: [
                { kind: 'state', stateId: 'hm-rpc.0.window.STATE', condition: '==', value: true, forMs: 900_000 },
                { kind: 'daily', time: '07:00' },
                { kind: 'state', stateId: 'hm-rpc.0.window.STATE', condition: 'changes', value: null, forMs: 0 },
                { kind: 'state', stateId: 'zigbee.0.temp', condition: '<', value: 18, forMs: 0 },
            ],
            notify: ['admin/system.user.admin', 'voice:assistant.0.tts.text', 'state'],
        },
        {
            id: 'j2',
            name: 'Battery',
            until: NOW + 3_600_000,
            paused: true,
            triggers: [{ kind: 'state', stateId: 'zigbee.0.temp', condition: 'changes', value: null, forMs: 0 }],
            notify: ['telegram.0/123'],
        },
        {
            id: 'j3',
            name: 'Old',
            until: NOW - 1,
            triggers: [{ kind: 'interval', minutes: 60 }],
            notify: ['voice:assistant.0.tts.text'],
        },
    ];
    const allowed = id => id === 'assistant.0.tts.text';
    const usages = collectStateUsages({ namespace: NAMESPACE, config: {}, jobs, allowed, now: NOW, lang: 'en' });

    assert.deepEqual(of(usages, 'hm-rpc.0.window.STATE'), [
        {
            id: 'hm-rpc.0.window.STATE',
            access: ['trigger'],
            where: ['Background jobs', 'Vacation', '== true for 15 min; changes'],
            objectId: `${NAMESPACE}.scheduled.jobs`,
            link: CHAT,
        },
    ]);
    const temp = of(usages, 'zigbee.0.temp');
    assert.deepEqual(
        temp.map(u => [u.where[1], u.where[2], u.active]),
        [
            ['Vacation', '< 18', undefined],
            ['Battery', 'changes', false],
        ],
    );
    const voice = of(usages, 'assistant.0.tts.text');
    assert.deepEqual(
        voice.map(u => [u.where.join(' > '), u.access, u.active]),
        [
            ['Background jobs > Vacation > Voice output', ['write'], undefined],
            ['Background jobs > Old > Voice output', ['write'], false],
        ],
    );
    assert.ok(!usages.some(u => u.id.includes('chat.answer') || u.id.startsWith('telegram')), 'chats are no states');

    // spoken only with "Write allowed" and not in simulation mode
    const notAllowed = collectStateUsages({ namespace: NAMESPACE, config: {}, jobs, allowed: () => false, now: NOW });
    assert.equal(of(notAllowed, 'assistant.0.tts.text')[0].active, false);
    const simulated = collectStateUsages({ namespace: NAMESPACE, config: {}, jobs, allowed, dryRun: true, now: NOW });
    assert.equal(of(simulated, 'assistant.0.tts.text')[0].active, false);
    assert.equal(of(simulated, 'hm-rpc.0.window.STATE')[0].active, undefined, 'a trigger acts in simulation mode');

    const german = collectStateUsages({ namespace: NAMESPACE, config: {}, jobs, allowed, now: NOW, lang: 'de' });
    assert.deepEqual(of(german, 'hm-rpc.0.window.STATE')[0].where, [
        'Hintergrundaufträge',
        'Vacation',
        '== true für 15 min; ändert sich',
    ]);
    assert.equal(of(german, 'assistant.0.tts.text')[0].where[2], 'Sprachausgabe');
});

test('watches of notify_when; two alike are one usage', () => {
    const watch = {
        id: 'w1',
        conversationId: 'c1',
        stateId: 'shelly.0.washer.power',
        condition: '<',
        value: 5,
        forMs: 180_000,
        text: 'The washing machine is done',
        until: NOW + 1000,
    };
    const usages = collectStateUsages({
        namespace: 'pi-agent.3',
        config: {},
        watches: [watch, { ...watch, id: 'w2', conversationId: 'c2' }, { ...watch, id: 'w3', text: '', until: NOW }],
        now: NOW,
        lang: 'en',
    });
    assert.deepEqual(usages, [
        {
            id: 'shelly.0.washer.power',
            access: ['trigger'],
            where: ['Notifications', 'The washing machine is done', '< 5 for 3 min'],
            objectId: 'pi-agent.3.scheduled.watches',
            link: '#tab-pi-agent-3',
        },
        {
            id: 'shelly.0.washer.power',
            access: ['trigger'],
            where: ['Notifications', 'w3', '< 5 for 3 min'],
            objectId: 'pi-agent.3.scheduled.watches',
            link: '#tab-pi-agent-3',
            active: false,
        },
    ]);
    const german = collectStateUsages({ namespace: NAMESPACE, config: {}, watches: [watch], now: NOW, lang: 'de' });
    assert.deepEqual(german[0].where, ['Benachrichtigungen', 'The washing machine is done', '< 5 für 3 min']);
});

test('scheduled writes and reminders spoken on a voice satellite', () => {
    const at = Date.UTC(2026, 11, 11, 22, 0);
    const planned = [
        { kind: 'write', at, state: 'hm-rpc.0.heater.STATE' },
        { kind: 'write', at, state: 'hm-rpc.0.heater.STATE' },
        { kind: 'write', at: at + 60_000, state: 'zigbee.0.plug.state', tts: 'assistant.0.satellites.kitchen.tts' },
        { kind: 'reminder', at, tts: 'assistant.0.satellites.kitchen.tts' },
        { kind: 'reminder', at },
    ];
    const allowed = id => id.startsWith('hm-rpc.0.');
    const usages = collectStateUsages({
        namespace: NAMESPACE,
        config: {},
        planned,
        allowed,
        timeZone: 'Europe/Berlin',
        lang: 'en',
    });
    assert.deepEqual(of(usages, 'hm-rpc.0.heater.STATE'), [
        { id: 'hm-rpc.0.heater.STATE', access: ['write'], where: ['Scheduled writes', '2026-12-11 23:00'], link: CHAT },
    ]);
    assert.deepEqual(of(usages, 'zigbee.0.plug.state')[0].active, false, 'its permission was taken away: not written');
    assert.deepEqual(
        of(usages, 'assistant.0.satellites.kitchen.tts').map(u => [u.where.join(' > '), u.active]),
        [
            ['Scheduled writes > 2026-12-11 23:01 > Voice output', undefined],
            ['Reminders > 2026-12-11 23:00', undefined],
        ],
    );
    assert.equal(usages.length, 4, 'a reminder told in a chat writes no state');

    const simulated = collectStateUsages({ namespace: NAMESPACE, config: {}, planned, allowed, dryRun: true });
    assert.ok(simulated.every(u => u.active === false));
    const german = collectStateUsages({ namespace: NAMESPACE, config: {}, planned, allowed, lang: 'de' });
    assert.equal(of(german, 'hm-rpc.0.heater.STATE')[0].where[0], 'Geplante Schreibvorgänge');
    assert.equal(of(german, 'assistant.0.satellites.kitchen.tts')[1].where[0], 'Erinnerungen');
});

test('messengers: the states their messages arrive in', () => {
    const usages = collectStateUsages({
        namespace: NAMESPACE,
        config: {},
        messengers: [{ instance: 'telegram.0', files: true }, { instance: 'max.0' }],
        lang: 'de',
    });
    assert.deepEqual(
        usages.map(u => [u.id, u.access, u.where.join(' > '), u.link]),
        [
            ['telegram.0.communicate.request', ['read', 'trigger'], 'Messenger > telegram.0', SETTINGS],
            ['telegram.0.communicate.pathFile', ['read', 'trigger'], 'Messenger > telegram.0', SETTINGS],
            ['max.0.communicate.request', ['read', 'trigger'], 'Messenger > max.0', SETTINGS],
        ],
    );
});

test('an unknown language gives English', () => {
    const usages = collectStateUsages({
        namespace: NAMESPACE,
        config: { writeRules: [{ scope: 'hm-rpc.0', write: true }] },
        lang: 'xx',
    });
    assert.equal(usages[0].where[0], 'Write permissions');
});

test('the filter by ids: the IDs themselves and the patterns that match one of them', () => {
    const usages = [
        { id: 'hm-rpc.0.a', where: ['1'] },
        { id: 'hm-rpc.0.*', pattern: true, where: ['2'] },
        { id: '/^zigbee\\.0\\./', pattern: true, where: ['3'] },
        { id: '/[broken/', pattern: true, where: ['4'] },
        { id: 'zigbee.0.b', where: ['5'] },
    ];
    const where = list => list.map(u => u.where[0]);
    assert.deepEqual(where(filterStateUsages(usages, ['hm-rpc.0.a'])), ['1', '2']);
    assert.deepEqual(where(filterStateUsages(usages, ['zigbee.0.b', 'other.0.c'])), ['3', '5']);
    assert.deepEqual(where(filterStateUsages(usages, ['other.0.c'])), []);
    assert.deepEqual(where(filterStateUsages(usages, [])), ['1', '2', '3', '4', '5']);
    assert.deepEqual(where(filterStateUsages(usages, undefined)), ['1', '2', '3', '4', '5']);
    assert.equal(patternToRegExp('/abc/gi').flags, 'i', 'g and y would make test() remember where it stopped');
});

test('io-package: the instance answers getStateUsages and still receives messages', () => {
    const common = require('../io-package.json').common;
    assert.equal(common.supportedMessages.stateUsages, true);
    assert.equal(common.messagebox, true);
});

/** Commands like the admin page sends them. */
function page(agent) {
    return (command, message = {}) =>
        new Promise(resolve => {
            const sendTo = agent.sendTo.bind(agent);
            agent.sendTo = (to, cmd, answer) => {
                agent.sendTo = sendTo;
                resolve(answer);
            };
            agent.onMessage({
                command,
                message,
                user: 'system.user.admin',
                from: 'system.adapter.admin.0',
                callback: { id: 1 },
            });
        });
}

/** Ask in the admin chat and wait for the answer. */
async function ask(agent, text) {
    const call = page(agent);
    await call('chatSend', { text });
    await waitFor(async () => !(await call('chatHistory')).busy, 'the answer');
}

/** A tool call turn and a closing answer, as faux responses. */
const turn = (f, name, args) => [
    f.fauxAssistantMessage(f.fauxToolCall(name, args), { stopReason: 'toolUse' }),
    f.fauxAssistantMessage('ok'),
];

const WINDOW = 'hm-rpc.0.window.STATE';
const HEATER = 'hm-rpc.0.heater.STATE';
const POWER = 'shelly.0.washer.power';

test('the message getStateUsages through main.js: write permissions, a job, a watch and a scheduled write', async () => {
    const f = await faux();
    const state = (name, type, write) => ({ type: 'state', common: { name, type, role: 'state', read: true, write } });
    const { agent } = await startAgent({
        dataDir: tmp(),
        config: { dryRun: true, writeRules: [{ scope: 'hm-rpc.0', write: true }] },
        seed: {
            objects: {
                [WINDOW]: state('Window', 'boolean', false),
                [HEATER]: state('Heater', 'boolean', true),
                [POWER]: state('Washer power', 'number', false),
            },
            states: {
                [WINDOW]: { val: false, ack: true, ts: 1 },
                [HEATER]: { val: true, ack: true, ts: 1 },
                [POWER]: { val: 400, ack: true, ts: 1 },
            },
        },
        responses: [
            ...turn(f, 'create_job', {
                name: 'Vacation',
                task: 'Tell me when the window is open.',
                triggers: [{ kind: 'state', id: WINDOW, condition: '==', value: true }],
            }),
            ...turn(f, 'notify_when', { id: POWER, condition: '<', value: 5, minutes: 3, text: 'Washer done' }),
            ...turn(f, 'schedule_set_state', { id: HEATER, val: false, minutes: 120 }),
        ],
    });
    await ask(agent, 'watch the window');
    await ask(agent, 'tell me when the washer is done');
    await ask(agent, 'switch the heater off in two hours');

    const call = page(agent);
    const all = await call('getStateUsages', { lang: 'de' });
    assert.equal(all.version, 1);
    assert.equal(all.error, undefined);
    const show = id => of(all.usages, id).map(u => [u.where[0], u.where[1], u.access.join(), u.link, u.active]);
    assert.deepEqual(show(WINDOW), [['Hintergrundaufträge', 'Vacation', 'trigger', CHAT, undefined]]);
    assert.deepEqual(show(POWER), [['Benachrichtigungen', 'Washer done', 'trigger', CHAT, undefined]]);
    // simulation mode: the write would only be logged
    assert.deepEqual(
        show(HEATER).map(u => [u[0], u[2], u[4]]),
        [['Geplante Schreibvorgänge', 'write', false]],
    );
    assert.deepEqual(show('hm-rpc.0.*'), [['Schreibrechte', 'hm-rpc.0', 'write', SETTINGS, false]]);

    // admin asks for one object: its own usages and the patterns that match it, in English without a language
    const one = await call('getStateUsages', { ids: [HEATER] });
    assert.deepEqual(
        one.usages.map(u => [u.id, u.where[0]]),
        [
            ['hm-rpc.0.*', 'Write permissions'],
            [HEATER, 'Scheduled writes'],
        ],
    );
    await stopAgent(agent);
});

test('getStateUsages tells what it could not read, and answers with the rest', async t => {
    const f = await faux();
    const { agent } = await startAgent({
        dataDir: tmp(),
        config: { writeRules: [{ scope: 'hm-rpc.0', write: true }] },
        responses: [f.fauxAssistantMessage('hi')],
    });
    agent.stateUsagesWaitMs = 50;
    // the timers of the fake adapter do not keep the process alive, and here nothing else waits
    const keepAlive = setInterval(() => {}, 1000);
    t.after(() => clearInterval(keepAlive));
    const inspect = agent.harness.inspect;
    agent.harness.inspect = () => Promise.reject(new Error('store closed'));
    const broken = await page(agent)('getStateUsages', {});
    assert.equal(broken.error, 'The scheduled writes could not be read: store closed');
    assert.deepEqual(
        broken.usages.map(u => u.id),
        ['hm-rpc.0', 'hm-rpc.0.*'],
    );

    agent.harness.inspect = () => new Promise(() => {}); // never answers
    assert.equal(
        (await page(agent)('getStateUsages', {})).error,
        'The scheduled writes could not be read: no answer in time',
    );
    agent.harness.inspect = inspect;

    agent.readyPromise = new Promise(() => {}); // still starting
    const starting = await page(agent)('getStateUsages', { ids: ['hm-rpc.0.x'] });
    assert.equal(starting.error, 'The instance is still starting');
    assert.deepEqual(
        starting.usages.map(u => u.id),
        ['hm-rpc.0.*'],
    );
    await stopAgent(agent);
});
