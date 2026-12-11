'use strict';

/**
 * Where pi-agent uses states: the answer to the message `getStateUsages` that admin sends to every instance with
 * `common.supportedMessages.stateUsages` (`StateUsagesRequest`, `StateUsagesAnswer` and `StateUsage` of js-controller 8).
 * admin shows it in the object browser (tab "Usage", markers in the tree) and warns with it before an object is deleted.
 *
 * - Write permissions (the table and the regular expressions under "Advanced"): patterns, read like the guard reads them
 * - Background jobs (scheduled.jobs): the states of their triggers, and the state they speak on
 * - Watches of notify_when (scheduled.watches): their state
 * - Scheduled writes (schedule_set_state) and reminders spoken on a voice satellite: the tasks of the conversation store
 * - Messengers: the states their messages arrive in
 *
 * All of it is in memory and small (at most 5 jobs and 20 watches), so the list is built anew for every request.
 */

const { parseAllowlist, scopePattern } = require('./guard');
const { formatLocal } = require('./time');

/** The texts of the places: the labels of the settings and of the chat tab where they exist. */
const WORDS = {
    'Write permissions': {
        en: 'Write permissions',
        de: 'Schreibrechte',
        ru: 'Права на запись',
        pt: 'Permissões de escrita',
        nl: 'Schrijfrechten',
        fr: "Droits d'écriture",
        it: 'Permessi di scrittura',
        es: 'Permisos de escritura',
        pl: 'Uprawnienia do zapisu',
        uk: 'Права на запис',
        'zh-cn': '写入权限',
    },
    'Write allowlist': {
        en: 'Write allowlist',
        de: 'Schreib-Freigabeliste',
        ru: 'Список разрешённых записей',
        pt: 'Lista de escrita permitida',
        nl: 'Toegestane schrijflijst',
        fr: "Liste d'écriture autorisée",
        it: 'Elenco di scrittura consentita',
        es: 'Lista de escritura permitida',
        pl: 'Lista dozwolonych zapisów',
        uk: 'Список дозволених записів',
        'zh-cn': '写入白名单',
    },
    'Confirmation required': {
        en: 'Confirmation required',
        de: 'Bestätigung erforderlich',
        ru: 'Требуется подтверждение',
        pt: 'Confirmação necessária',
        nl: 'Bevestiging vereist',
        fr: 'Confirmation requise',
        it: 'Conferma richiesta',
        es: 'Confirmación requerida',
        pl: 'Wymagane potwierdzenie',
        uk: 'Потрібне підтвердження',
        'zh-cn': '需要确认',
    },
    'Background jobs': {
        en: 'Background jobs',
        de: 'Hintergrundaufträge',
        ru: 'Фоновые задания',
        pt: 'Tarefas em segundo plano',
        nl: 'Achtergrondtaken',
        fr: "Tâches d'arrière-plan",
        it: 'Attività in background',
        es: 'Tareas en segundo plano',
        pl: 'Zadania w tle',
        uk: 'Фонові завдання',
        'zh-cn': '后台任务',
    },
    Notifications: {
        en: 'Notifications',
        de: 'Benachrichtigungen',
        ru: 'Уведомления',
        pt: 'Notificações',
        nl: 'Meldingen',
        fr: 'Notifications',
        it: 'Notifiche',
        es: 'Notificaciones',
        pl: 'Powiadomienia',
        uk: 'Сповіщення',
        'zh-cn': '通知',
    },
    'Scheduled writes': {
        en: 'Scheduled writes',
        de: 'Geplante Schreibvorgänge',
        ru: 'Запланированные записи',
        pt: 'Escritas agendadas',
        nl: 'Geplande schrijfacties',
        fr: 'Écritures planifiées',
        it: 'Scritture pianificate',
        es: 'Escrituras programadas',
        pl: 'Zaplanowane zapisy',
        uk: 'Заплановані записи',
        'zh-cn': '计划写入',
    },
    Reminders: {
        en: 'Reminders',
        de: 'Erinnerungen',
        ru: 'Напоминания',
        pt: 'Lembretes',
        nl: 'Herinneringen',
        fr: 'Rappels',
        it: 'Promemoria',
        es: 'Recordatorios',
        pl: 'Przypomnienia',
        uk: 'Нагадування',
        'zh-cn': '提醒',
    },
    Messengers: {
        en: 'Messengers',
        de: 'Messenger',
        ru: 'Мессенджеры',
        pt: 'Mensageiros',
        nl: 'Messengers (chat-apps)',
        fr: 'Messageries',
        it: 'Messaggistica',
        es: 'Mensajería',
        pl: 'Komunikatory',
        uk: 'Месенджери',
        'zh-cn': '即时通讯',
    },
    'Voice output': {
        en: 'Voice output',
        de: 'Sprachausgabe',
        ru: 'Голосовой вывод',
        pt: 'Saída de voz',
        nl: 'Spraakuitvoer',
        fr: 'Sortie vocale',
        it: 'Uscita vocale',
        es: 'Salida de voz',
        pl: 'Wyjście głosowe',
        uk: 'Голосовий вивід',
        'zh-cn': '语音输出',
    },
    changes: {
        en: 'changes',
        de: 'ändert sich',
        ru: 'изменяется',
        pt: 'muda',
        nl: 'verandert',
        fr: 'change',
        it: 'cambia',
        es: 'cambia',
        pl: 'zmienia się',
        uk: 'змінюється',
        'zh-cn': '变化',
    },
    'for %n min': {
        en: 'for %n min',
        de: 'für %n min',
        ru: '%n мин',
        pt: 'durante %n min',
        nl: '%n min lang',
        fr: 'pendant %n min',
        it: 'per %n min',
        es: 'durante %n min',
        pl: 'przez %n min',
        uk: '%n хв',
        'zh-cn': '持续 %n 分钟',
    },
};

/**
 * A text of WORDS in a language; English for an unknown one.
 *
 * @param {string} word key of WORDS
 * @param {string | undefined} lang language of the request
 * @param {number} [n] replaces "%n"
 * @returns {string} text
 */
function translate(word, lang, n) {
    const texts = WORDS[word];
    const text = (lang && Object.hasOwn(texts, lang) && texts[lang]) || texts.en;
    return n === undefined ? text : text.replace('%n', String(n));
}

/** How admin tells a regular expression from a pattern with "*" (`/.../flags`). */
const REGEX_LIKE = /^\/(.+)\/([a-z]*)$/;

/**
 * The patterns of a scope of the table "Write permissions", so that admin matches exactly the IDs the guard allows
 * (scopePattern): a scope with "*" as it is (both anchor it and escape the same characters), else the ID itself and
 * "<id>.*" for everything below it.
 *
 * @param {unknown} scope scope as entered
 * @returns {Array<{ id: string, pattern?: boolean }>} IDs and patterns; none for an empty scope
 */
function scopeUsageIds(scope) {
    const text = String(scope ?? '').trim();
    if (!text) {
        return [];
    }
    if (!text.includes('*')) {
        return [{ id: text }, { id: `${text}.*`, pattern: true }];
    }
    // "/a*/i" would be read as a regular expression: then the expression of the guard itself
    return [{ id: REGEX_LIKE.test(text) ? String(scopePattern(text)) : text, pattern: true }];
}

/**
 * The condition of a job trigger or a watch in words, without the state: "== true for 15 min".
 *
 * @param {{ condition?: string, value?: unknown, forMs?: number }} trigger trigger or watch
 * @param {string | undefined} lang language
 * @returns {string} condition
 */
function conditionText(trigger, lang) {
    const condition =
        trigger.condition === 'changes'
            ? translate('changes', lang)
            : `${trigger.condition} ${JSON.stringify(trigger.value)}`;
    return trigger.forMs
        ? `${condition} ${translate('for %n min', lang, Math.round(trigger.forMs / 60_000))}`
        : condition;
}

/**
 * One usage per place and ID: the accesses of both are merged, and it is active if one of them is.
 *
 * @param {import('./types').StateUsage[]} usages usages
 * @returns {import('./types').StateUsage[]} merged
 */
function mergeUsages(usages) {
    const byKey = new Map();
    for (const usage of usages) {
        const key = JSON.stringify([usage.id, Boolean(usage.pattern), usage.where]);
        const known = byKey.get(key);
        if (!known) {
            byKey.set(key, { ...usage, access: [...(usage.access || [])] });
            continue;
        }
        for (const access of usage.access || []) {
            if (!known.access.includes(access)) {
                known.access.push(access);
            }
        }
        if (usage.active !== false) {
            delete known.active;
        }
    }
    return [...byKey.values()];
}

/**
 * Every state pi-agent uses, in the language of the request.
 *
 * @param {object} options what the instance knows
 * @param {string} options.namespace the instance, e.g. "pi-agent.0"
 * @param {Partial<ioBroker.AdapterConfig>} options.config native settings: writeRules, writeAllow, confirmRequired
 * @param {boolean} [options.dryRun] simulation mode: nothing is written, so no write is active
 * @param {(id: string) => boolean} [options.allowed] whether the write permissions allow writing a state now
 * @param {object[]} [options.jobs] background jobs (lib/jobs.js)
 * @param {object[]} [options.watches] watches of notify_when (lib/watches.js)
 * @param {Array<{ kind: string, at: number, state?: string, tts?: string }>} [options.planned] scheduled writes
 *   ("write") and reminders ("reminder") not done yet; tts: the voice satellite their message is spoken on
 * @param {Array<{ instance: string, files?: boolean }>} [options.messengers] messenger instances the agent listens on;
 *   files: voice messages or photos are on
 * @param {string} [options.timeZone] time zone of the house
 * @param {number} [options.now] now (ms)
 * @param {string} [options.lang] language of the texts
 * @returns {import('./types').StateUsage[]} usages
 */
function collectStateUsages(options) {
    const { namespace, lang, dryRun = false } = options;
    const config = options.config || {};
    const allowed = options.allowed || (() => true);
    const now = options.now ?? Date.now();
    const instanceId = `system.adapter.${namespace}`;
    const settings = `#tab-instances/config/${instanceId}`;
    // the chat of the instance, with the jobs above it: admin names the tab of a non-singleton adapter "tab-<name>-<n>"
    const chat = `#tab-${namespace.replace(/\.(\d+)$/, '-$1')}`;
    const result = [];
    const add = (usage, inactive) => result.push(inactive ? { ...usage, active: false } : usage);

    // like parseWriteRules: only a row with "Write allowed" counts, "Confirmation required" only there
    const permissions = translate('Write permissions', lang);
    for (const row of Array.isArray(config.writeRules) ? config.writeRules : []) {
        if (!row?.write) {
            continue;
        }
        const scope = String(row.scope ?? '').trim();
        const where = [permissions, scope, ...(row.confirm ? [translate('Confirmation required', lang)] : [])];
        for (const entry of scopeUsageIds(scope)) {
            add({ ...entry, access: ['write'], where, objectId: instanceId, link: settings }, dryRun);
        }
    }
    // like the start: one regular expression per line, without flags and unanchored; comments and broken lines count not
    const lists = { writeAllow: 'Write allowlist', confirmRequired: 'Confirmation required' };
    for (const [field, label] of Object.entries(lists)) {
        for (const line of String(config[field] || '').split(/\r?\n/)) {
            const [re] = parseAllowlist(line);
            if (re) {
                const where = [permissions, translate(label, lang), line.trim()];
                add(
                    { id: String(re), pattern: true, access: ['write'], where, objectId: instanceId, link: settings },
                    dryRun,
                );
            }
        }
    }

    const jobsWord = translate('Background jobs', lang);
    for (const job of options.jobs || []) {
        if (!job || !Array.isArray(job.triggers)) {
            continue;
        }
        const name = String(job.name || job.id);
        const objectId = `${namespace}.scheduled.jobs`;
        const inactive = Boolean(job.paused) || Number(job.until) <= now;
        // one usage per state, with all its conditions
        const conditions = new Map();
        for (const trigger of job.triggers) {
            if (trigger?.kind === 'state' && typeof trigger.stateId === 'string' && trigger.stateId) {
                conditions.set(trigger.stateId, [
                    ...(conditions.get(trigger.stateId) || []),
                    conditionText(trigger, lang),
                ]);
            }
        }
        for (const [id, texts] of conditions) {
            add({ id, access: ['trigger'], where: [jobsWord, name, texts.join('; ')], objectId, link: chat }, inactive);
        }
        // like sendToJob: spoken only with "Write allowed" for the state and not in simulation mode
        for (const key of Array.isArray(job.notify) ? job.notify : []) {
            const id = typeof key === 'string' && key.startsWith('voice:') ? key.slice('voice:'.length) : '';
            if (id) {
                const where = [jobsWord, name, translate('Voice output', lang)];
                add({ id, access: ['write'], where, objectId, link: chat }, inactive || dryRun || !allowed(id));
            }
        }
    }

    for (const watch of options.watches || []) {
        if (watch && typeof watch.stateId === 'string' && watch.stateId) {
            const where = [
                translate('Notifications', lang),
                String(watch.text || watch.id),
                conditionText(watch, lang),
            ];
            const objectId = `${namespace}.scheduled.watches`;
            add({ id: watch.stateId, access: ['trigger'], where, objectId, link: chat }, Number(watch.until) <= now);
        }
    }

    const zone = options.timeZone || 'UTC';
    for (const task of options.planned || []) {
        const when = Number.isFinite(task?.at) ? formatLocal(task.at, zone, { zone: false }) : '';
        if (task?.kind === 'write' && task.state) {
            // when it is due the permission is checked again: one taken away in the meantime stops it
            const where = [translate('Scheduled writes', lang), when];
            add({ id: task.state, access: ['write'], where, link: chat }, dryRun || !allowed(task.state));
            if (task.tts) {
                add(
                    { id: task.tts, access: ['write'], where: [...where, translate('Voice output', lang)], link: chat },
                    dryRun,
                );
            }
        } else if (task?.kind === 'reminder' && task.tts) {
            add({ id: task.tts, access: ['write'], where: [translate('Reminders', lang), when], link: chat }, dryRun);
        }
    }

    for (const messenger of options.messengers || []) {
        const where = [translate('Messengers', lang), messenger.instance];
        const usage = { access: ['read', 'trigger'], where, objectId: instanceId, link: settings };
        add({ id: `${messenger.instance}.communicate.request`, ...usage });
        // the messenger adapter names the file of a voice message or a photo there
        if (messenger.files) {
            add({ id: `${messenger.instance}.communicate.pathFile`, ...usage });
        }
    }

    return mergeUsages(result);
}

/**
 * A pattern of a usage as admin reads it: "/regex/flags" or "*" as wildcard; null if it is broken.
 *
 * @param {string} pattern pattern
 * @returns {RegExp | null} expression
 */
function patternToRegExp(pattern) {
    try {
        const m = pattern.match(REGEX_LIKE);
        if (m) {
            return new RegExp(m[1], m[2].replace(/[gy]/g, ''));
        }
        return new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    } catch {
        return null;
    }
}

/**
 * Only the usages of the requested IDs, and the patterns that match one of them.
 *
 * @param {import('./types').StateUsage[]} usages usages
 * @param {string[] | undefined} ids requested IDs; empty or missing: all
 * @returns {import('./types').StateUsage[]} usages
 */
function filterStateUsages(usages, ids) {
    if (!ids?.length) {
        return usages;
    }
    const wanted = new Set(ids);
    return usages.filter(usage => {
        if (!usage.pattern) {
            return wanted.has(usage.id);
        }
        const re = patternToRegExp(usage.id);
        return !!re && ids.some(id => re.test(id));
    });
}

module.exports = { collectStateUsages, filterStateUsages, patternToRegExp, scopeUsageIds };
