// i18n.js — one dictionary, one lookup, one language.
//
// English ("en") is the source and the fallback: every key has an English string, and a missing
// Russian string falls back to English instead of showing a raw key. The chosen language is a
// per-browser preference (`localStorage['ufa.lang']`), never workspace state and never saved to
// Firestore.
//
// Static markup is translated with attributes, so no element needs a second copy:
//   data-i18n="key"              -> textContent
//   data-i18n-html="key"         -> innerHTML (only for strings that carry markup)
//   data-i18n-title="key"        -> title attribute
//   data-i18n-placeholder="key"  -> placeholder attribute
//   data-i18n-aria-label="key"   -> aria-label attribute
//   data-i18n-label="key"        -> label attribute (optgroup)
//
// JavaScript-generated text calls t('key', params). Switching the language calls applyI18n()
// and dispatches `languageChanged` on window, so panels built by script re-render themselves.
//
// This module does not touch window/document at import time: node checks can import it, and
// devtests.html can drive it with setLanguage(). Its only import is the pure phrase table.

import { UI_PAIRS } from './i18nUI.js';

export const LANGUAGES = ['en', 'ru'];
export const DEFAULT_LANGUAGE = 'en';
export const STORAGE_KEY = 'ufa.lang';

// The language toggle names the language you will get by clicking it, not the one you see now.
export const TOGGLE_LABELS = {
    toRussian: 'Переключиться на русский',
    toEnglish: 'Switch to English'
};

const uiEntries = (langIndex) => Object.fromEntries(UI_PAIRS.map((pair) => [pair[0], pair[langIndex]]));

export const DICTIONARY = {
    en: {
        // ── language toggle ───────────────────────────────────────────────
        'lang.toggleTitle': 'Change language',

        // ── tab bar ───────────────────────────────────────────────────────
        'tab.barAria': 'Workspace views',
        'tab.map': '🗺️ Map',
        'tab.routes': '🛣️ Routes',
        'tab.stops': '🚏 Stops',
        'tab.vehicles': '🚌 Vehicles',
        'tab.places': '📍 Places',
        'tab.schemes': '🧩 Schemes',
        'tab.stats': '📊 Stats',
        'tab.calibration': '⚖️ Calibration',
        'tab.demandDistribution': '🧭 Demand distribution',
        'tab.roles': '👥 Roles & Users',
        'tab.history': '📜 History',
        'tab.dictionary': '📖 Dictionary',

        // ── scenario bar ──────────────────────────────────────────────────
        'scenario.region': 'Scenario',
        'scenario.kicker': 'Baseline / scenarios',
        'scenario.selectAria': 'Choose a scenario',
        'scenario.selectTitle': 'Choose a saved scenario',
        'scenario.switch': 'Switch',
        'scenario.switchTitle': "Load the selected scenario's model inputs",
        'scenario.save': 'Save',
        'scenario.saveTitle': 'Overwrite the active scenario with the current model inputs',
        'scenario.saveAs': 'Save as…',
        'scenario.saveAsTitle': 'Store the current model inputs as a new scenario',
        'scenario.delete': 'Delete',
        'scenario.deleteTitle': 'Delete the selected scenario',
        'scenario.rollback': 'Roll back',
        'scenario.rollbackTitle': 'Undo the last switch or rollback',
        'scenario.rateBand': 'Rate band',
        'scenario.rateBandTitle': 'Compare the active scenario at the low, central and high trip rate',
        'scenario.noteDefault': 'Baseline is the reference day. Save it to move the reference; scenarios show their delta against it.',
        'scenario.baseline': 'Baseline',
        'scenario.workingCopy': 'Working copy',
        'scenario.noSaved': 'No saved scenarios yet',
        'scenario.noteActive': 'Active: {name}. Edits stay in the working copy until you press Save. Patches cover routes, timetable, fleet, demand, costs and shift rules.',
        'scenario.noteBaselineSaved': 'Active: Baseline. Save Baseline to move the reference; every saved scenario shows its delta against it.',
        'scenario.noteBaselineNoRef': 'Baseline — no saved reference yet. Save Baseline to start comparing scenarios against this day.',
        'scenario.noteWorkingCopy': 'Working copy — no scenario is active. Choose Baseline or a saved scenario and Switch; Save will not overwrite either until you do.',
        'scenario.rollbackPoint': 'Rollback point: {label}',
        'scenario.noRollbackPoint': 'No rollback point yet',
        'scenario.msgSaved': 'Saved "{name}". Ordinary edits autosave to the workspace; press Save to fold them into this scenario.',
        'scenario.msgBaselineUpdated': 'Baseline updated to the model inputs on screen. Scenario deltas are measured against it.',
        'scenario.msgNoActive': 'No scenario is active. Switch to Baseline or a saved scenario before saving.',
        'scenario.msgUpdated': 'Updated "{name}".',
        'scenario.msgBaselineAlready': 'Baseline is already active.',
        'scenario.msgAlreadyActive': 'That scenario is already active.',
        'scenario.msgBaselineCannotDelete': 'Baseline is the reference and cannot be deleted. Save it to move the reference.',
        'scenario.msgDeleted': 'Deleted "{name}".',
        'scenario.msgSwitched': 'Switched to "{name}". Roll back any time from the scenario bar.',
        'scenario.msgRolledBack': 'Rolled back to "{name}".',

        // ── sidebar: session and workspace ────────────────────────────────
        'sidebar.cloudSynced': '☁️ Cloud Synced',
        'sidebar.lockAllTitle': 'Lock Entire Workspace',
        'sidebar.lockAll': '🔓 Lock All',
        'sidebar.locked': '🔒 Locked',
        'sidebar.shareTitle': 'Copy Share Link',
        'sidebar.share': '🔗 Share',
        'sidebar.inviteTitle': 'Invite Editor',
        'sidebar.invite': '👥 Invite',
        'sidebar.viewer': '👤 Viewer',
        'sidebar.switchAccountTitle': 'Switch to an email account',
        'sidebar.logIn': 'Log In',
        'sidebar.logOut': 'Log Out',
        'sidebar.popError': '⚠️ Population data failed to load. Showing placeholder estimates — do not rely on these numbers.',
        'sidebar.voronoiPending': { one: 'stop pending place refinement', other: 'stops pending place refinement' },
        'sidebar.showing': 'Showing:',
        'sidebar.recalculate': '↻ Recalculate',
        'sidebar.recalculateTitle': 'Clear cached figures and recompute the model from current inputs',
        'sidebar.recalculating': '↻ Recalculating…',
        'sidebar.workspace': 'Workspace:',
        'sidebar.renameWorkspaceTitle': 'Rename workspace',
        'sidebar.forkWorkspaceTitle': 'Fork current workspace into a new one',
        'sidebar.newWorkspaceTitle': 'Create blank workspace',
        'sidebar.deleteWorkspaceTitle': 'Delete current workspace',
        'sidebar.exportTitle': 'Download Backup JSON',
        'sidebar.export': '⬇️ Export',
        'sidebar.importTitle': 'Upload Backup JSON',
        'sidebar.import': '⬆️ Import',
        'sidebar.workspaceSize': 'Workspace size',
        'sidebar.advanced': 'Advanced / Paste ID',
        'sidebar.clickToCopy': 'Click to copy',
        'sidebar.pasteIdPlaceholder': 'Paste Workspace ID here',
        'sidebar.loadId': 'Load ID',

        // ── sidebar: map settings ─────────────────────────────────────────
        'sidebar.colorMode': 'Color Mode:',
        'sidebar.colorFlow': 'Load Flow',
        'sidebar.colorRoute': 'Route Identity',
        'sidebar.catchments': 'Show 400m Catchments',
        'sidebar.inventory': 'Show Full Stop Inventory',
        'sidebar.gridLayer': 'Grid Layer:',
        'sidebar.alignGrid': '📐 Align Grid',
        'sidebar.networkSettings': '🌐 Network Settings',

        // ── sidebar: grid layer options ───────────────────────────────────
        'grid.none': 'None',
        'grid.groupPopulation': 'Population',
        'grid.pop': 'GHSL Population',
        'grid.groupTotalPoi': 'Total POI',
        'grid.poiTotal': 'Total POI Attraction',
        'grid.poiTotalRaw': 'Total POI Raw Count',
        'grid.groupCategory': 'Category Attraction',
        'grid.poiOffice': 'Office Attraction',
        'grid.poiRetail': 'Retail Attraction',
        'grid.poiFactory': 'Factory Attraction',
        'grid.poiHealth': 'Health Attraction',
        'grid.poiEdu': 'Education Attraction',
        'grid.poiPark': 'Park Attraction',
        'grid.poiCulture': 'Culture Attraction',
        'grid.poiTransport': 'Transport Attraction',
        'grid.groupLandUse': 'Land Use',
        'grid.poiResidential': 'Residential Share',
        'grid.groupDemandZones': 'Demand Zones',
        'grid.demandTripOrigin': 'Trip origins (production, trips/km²)',
        'grid.demandTripDestination': 'Trip destinations (attraction, trips/km²)',
        'grid.demandTripDensity': 'Trip density (total, origins + destinations, trips/km²)',
        'grid.demandPartners': 'Tour partners (click a zone)',
        'grid.groupDemandModel': 'Demand Model',
        'grid.places': 'Places (destination set)',

        // ── sidebar: editing modes and route editor ───────────────────────
        'sidebar.modeDefault': '🖱️ Default',
        'sidebar.modeAddStopTitle': 'Add a stop by clicking the map. The new stop joins the active route only if you selected that route yourself.',
        'sidebar.modeAddStop': '📍 Add Stop',
        'sidebar.modeMoveStopTitle': 'Drag a stop to move it. Outside this mode a stop cannot be dragged, so a zoomed-out map cannot move the network by accident.',
        'sidebar.modeMoveStop': '🖱️ Move Stop',
        'sidebar.modeInspectGrid': '🔍 Inspect Grid',
        'sidebar.deselectRouteTitle': 'Deselect Route',
        'sidebar.addOperator': '➕ Add New Operator',
        'sidebar.operatorsRoutes': 'Operators & Routes',
        'sidebar.editActiveRoute': '✏️ Editing the active route',
        'sidebar.manageStops': 'Manage Stops',
        'sidebar.manageStopsHint': "Drag a stop to reorder it · pencil to rename · the segment table below edits ONE link's manual override, not the whole route. Load figures are deliberately absent: this list is for editing, and Routes › Segment load shows the same links with their riders.",
        'sidebar.colSegment': 'Segment',
        'sidebar.colKm': 'Km',
        'sidebar.colKmTitle': 'Great-circle length of this link, from the stop coordinates',
        'sidebar.clearRoute': '🧹 Clear Current Route',
        'sidebar.retryOsm': '🔄 Retry Missing OSM Data',
        'sidebar.retryOsmCount': '🔄 Retry Missing OSM Data ({count})',
        'sidebar.retrying': '🔄 Retrying ({done}/{total})…',
        'sidebar.stopRetrying': '⏹ Stop Retrying ({done}/{total})…',
        'sidebar.deleteOperatorTitle': 'Delete Operator',
        'sidebar.forkProposedTitle': 'Fork as Proposed',
        'sidebar.deleteProposedTitle': 'Delete Proposed Route',
        'sidebar.routeModeTitle': 'Route mode: {mode}',
        'sidebar.bottomHint': 'The eight tabs beside this sidebar are Map, Routes, Stops, Vehicles, Places, Stats, Calibration and Demand distribution, and every view that once had a shortcut button opens there: vehicle models and fleet in Vehicles, calibration (model, ridership, observed loads) in Calibration, capacity and route service in Routes, demand diagnostics in Stats, and days & trip timing in Demand distribution. The sidebar edits; the tabs show what the model computed from those edits. A place is derived from its stops, so it is edited through them. Network settings still opens here as a dialog.',

        // ── sidebar: clock and vehicles ───────────────────────────────────
        'sim.clock': 'Clock',
        'sim.timeTitle': 'The minute every visible route answers',
        'sim.stepTitle': 'Step forward 5 minutes',
        'sim.toggleTitle': 'Show the vehicles of every route switched on, at this time',
        'sim.vehiclesOff': '🚌 Vehicles: off',
        'sim.vehiclesOn': '🚌 Vehicles: on',
        'sim.off': 'Off. The map shows routes, not vehicles.',
        'sim.noRoutesOn': 'No routes are switched on, so there is nothing to draw.',
        'sim.noVehicleAt': 'No vehicle is on the road at {time}.',
        'sim.onRoad': { one: '<b>{count}</b> vehicle on {routes} at <b>{time}</b>.', other: '<b>{count}</b> vehicles on {routes} at <b>{time}</b>.' },
        'sim.routesCount': { one: '{count} route', other: '{count} routes' },
        'sim.routesPrepositional': { one: '{count} route', other: '{count} routes' },
        'sim.noService': 'No service set for {routes}, so those routes show nothing.',
        'sim.loadBands': 'Circle colour is the load band: green 1–3, amber 4, red 5. Hollow grey means the head count is not known at this minute. Hover a circle for the number on board and the capacity it was measured against.',
        'sim.noLevel': { one: ' {count} vehicle has a head count but no assigned vehicle, so no band.', other: ' {count} vehicles have a head count but no assigned vehicle, so no band.' },
        'sim.unknown': { one: ' {count} vehicle has no solved row at this minute, so no number.', other: ' {count} vehicles have no solved row at this minute, so no number.' },
        'sim.mapNotReady': 'The map is not ready, so vehicles cannot be drawn yet.',

        // ── animation card (sidebar) ──────────────────────────────────────
        'anim.ariaLabel': 'Vehicle animation: schedule and kinematics',
        'anim.title': 'Vehicle animation',
        'anim.attribution': 'schedule + kinematics — derived positions',
        'anim.attributionTitle': 'A dot is a scheduled run moving at the stated speed along the route geometry. No loads, no boardings, no invented vehicles: boardings arrive with the demand model (2.4.3/2.4.4).',
        'anim.play': '▶ Play',
        'anim.pause': '⏸ Pause',
        'anim.playTitle': 'Play the day forward ({speed} service minutes per second).',
        'anim.filterAria': 'Routes to animate',
        'anim.filterTitle': 'Choose routes to animate: pick any mix, or a preset by operator, mode or corridor',
        'anim.filterPickerAria': 'Route selection',
        'anim.filterSearchAria': 'Find a route',
        'anim.filterSearchPlaceholder': 'Find a route',
        'anim.filterDone': 'Done',
        'anim.filterNone': 'No routes',
        'anim.filterCount': { one: '{count} route selected', other: '{count} routes selected' },
        'anim.filterPresets': 'Quick picks',
        'anim.filterOperators': 'Operators',
        'anim.filterModes': 'Modes',
        'anim.filterCorridors': 'Corridors',
        'anim.filterNoOperator': 'No operator',
        'anim.filterEmpty': 'No routes are switched on for this day type.',
        'anim.noSelectedMessage': 'No routes are selected for this animation. Pick one or more routes in the route selector.',
        'anim.scrubAria': 'Minute of the service day',
        'anim.windowTitle': 'The window this animation sweeps.',
        'anim.windowClippedTitle': 'The selected window wraps past midnight and is clipped at 24:00: the service day is one clock.',
        'anim.filterAll': 'All routes ({n})',
        'anim.filterCorridor': 'Corridor · {name} ({count})',
        'anim.runNote': { one: '{count} run in {window} · marks are run boundaries', other: '{count} runs in {window} · marks are run boundaries' },
        'anim.runNoteTitle': '{note}. Each mark on the scrubber is a RUN boundary (departure and arrival), not a bus; which vehicle works which run is 2.5.0 (duties).',
        'anim.noRoutesMessage': 'No routes are switched on, so there is nothing to animate. Switch a route on in the sidebar.',
        'anim.clipNote': ' The selected window wraps past midnight and is clipped at 24:00: the service day is one clock, so the rest of the window is not animated.',
        'anim.failedOne': ' One route could not be built: {list}.',
        'anim.failedMany': ' {n} routes could not be built: {list}.',
        'anim.noServiceMessage': 'No service is set for {list}, so there are no departures to animate.{failed}{clip}',
        'anim.noServiceShort': 'No service is set for {list}.',
        'anim.noDeparturesMessage': 'No departures in {window} for these routes.{who}{failed}{clip}',
        'anim.outsideWindowMessage': 'The clock is at <b>{clock}</b>, outside the window this animation sweeps ({window}). The scrubber is parked at the window edge; Play starts again at {start}. The coloured map circles follow the same clock.{clip}',
        'anim.outsideStatsNote': 'The scrubber sweeps only its window; the clock and the coloured map circles are not limited by it.',
        'anim.noVehiclesMessage': { one: 'No vehicle is on the road at {clock}. {count} run serves {window}.{clip}', other: 'No vehicle is on the road at {clock}. {count} runs serve {window}.{clip}' },
        'anim.routesCount': { one: '{count} route', other: '{count} routes' },
        'anim.showingHead': { one: "<b>{count}</b> scheduled vehicle position at <b>{clock}</b> on {routes}. The map's coloured circles show them only while <b>Vehicles</b> is on.", other: "<b>{count}</b> scheduled vehicle positions at <b>{clock}</b> on {routes}. The map's coloured circles show them only while <b>Vehicles</b> is on." },
        'anim.capped': "{capped} over the panel's information cap of {cap}.",
        'anim.filterNote': "The route filter narrows this strip's count and marks only; the coloured circles on the map follow the sidebar's route switches.",
        'anim.statsNote': 'The panel draws no vehicle of its own: the coloured circles are on the map, from the same clock, and a circle is a scheduled run, not a load.',

        // ── period selector (sidebar) ─────────────────────────────────────
        'period.wholeDay': 'Whole day',
        'period.wholeDayTitle': 'The whole day, as one figure',
        'period.noteDailyHtml': 'All four windows added together · <b>{n}</b> riders/day served',
        'period.noteDaily': 'Whole day selected.',
        'period.ridersHtml': ' · <b>{n}</b> riders in this window',
        'period.solvedIn': ' · solved in {ms} ms, this window alone',
        'period.tailNote': "Route choice follows this window's own departures; the day is unchanged.",

        // ── roles and session ─────────────────────────────────────────────
        'role.owner': 'Workspace owner',
        'role.editor': 'Editor',
        'role.overwatch': 'Overwatch',
        'role.viewer': 'Viewer',
        'role.app_owner': 'App owner',
        'role.planner': 'Planner',
        'role.collector': 'Data collector',
        'role.guestViewer': 'Guest viewer',
        'role.readOnly': '👁️ Read-Only View',
        'role.readOnlyGuest': '👁️ Read-Only — you are a guest. Click Log In if the owner gave your account a role.',
        'role.readOnlyNoWorkspace': '👁️ Read-Only Guest — open a shared workspace link to view a plan.',

        // ── storage meter ─────────────────────────────────────────────────
        'storage.last': 'Last {source}.',
        'storage.sourceSaved': 'saved',
        'storage.sourceLoaded': 'loaded',
        'storage.sourceLocalBackup': 'local backup',

        // ── data labels (modes, categories, period names, dev banner) ─────
        'mode.bus': 'Bus',
        'serviceMode.timetable': 'timetable',
        'serviceMode.basic': 'basic',
        'serviceMode.fleet': 'fleet',
        'serviceMode.headway': 'headway',
        'mode.trolleybus': 'Trolleybus',
        'mode.tram': 'Tram',
        'mode.railroad': 'Railroad',
        'mode.subway': 'Subway',
        'mode.ferry': 'Ferry',
        'sidebar.categoryCurrent': 'current',
        'sidebar.categoryProposed': 'proposed',
        'period.am': 'Morning peak',
        'period.day': 'Daytime',
        'period.pm': 'Evening peak',
        'period.night': 'Night',
        'banner.testMode': '🧪 TEST MODE — cloud sync disabled.',

        // ── auth dialog ───────────────────────────────────────────────────
        'auth.title': '🔐 Cloud Sync Login',
        'auth.intro': 'Log in to save and load your routes across devices.',
        'auth.email': 'Email',
        'auth.password': 'Password',
        'auth.logIn': 'Log In',
        'auth.guest': 'Continue as viewer (guest)',
        'auth.loggingIn': 'Logging in...',
        'auth.signingInViewer': 'Signing in as viewer...',
        'auth.error': 'Error: {message}',

        // ── shared modal words ────────────────────────────────────────────
        'modal.cancel': 'Cancel',
        'modal.close': 'Close',
        'modal.apply': 'Apply',

        // ── modals ────────────────────────────────────────────────────────
        'modal.path.title': '🔀 Select Connection Path',
        'modal.path.intro': 'Multiple paths found between',
        'modal.path.and': 'and',
        'modal.path.choose': 'Choose how to connect them:',
        'modal.path.confirm': 'Confirm Selection',
        'modal.review.title': '⚠️ Segment Review Required',
        'modal.review.text': 'A stop on this segment was moved more than 50 meters. Would you like to confirm the automatically fetched road path, or open the drawing editor to manually adjust it?',
        'modal.review.osrm': 'Confirm OSRM',
        'modal.review.edit': 'Open Editor',
        'modal.grid.title': '📐 Grid Alignment',
        'modal.grid.text': 'Nudge the selected grid visually until it aligns with the roads.',
        'modal.grid.target': 'Target Grid:',
        'modal.grid.pop': 'Population Grid (GHSL)',
        'modal.grid.baseline': 'Baseline POI Grid',
        'modal.grid.offsetX': 'Offset X (Lon)',
        'modal.grid.offsetY': 'Offset Y (Lat)',
        'modal.grid.zero': 'Zero Offset',
        'modal.route.number': 'Number of route',
        'modal.route.name': 'Name of route (optional)',
        'modal.route.namePlaceholder': 'For example: Airport Express',
        'modal.route.mode': 'Mode',
        'modal.newRoute.title': '➕ New Route',
        'modal.newRoute.create': 'Create',
        'modal.routeSettings.title': '⚙️ Route Settings',
        'modal.routeSettings.customLine': 'Custom line (track geometry)',
        'modal.routeSettings.editLine': 'Edit line',
        'modal.routeSettings.category': 'Category',
        'modal.routeSettings.current': 'Current',
        'modal.routeSettings.proposed': 'Proposed',
        'modal.routeSettings.scope': 'Route type',
        'modal.routeSettings.municipal': 'Municipal',
        'modal.routeSettings.intermunicipal': 'Intermunicipal',
        'modal.routeSettings.operator': 'Operator',
        'modal.routeSettings.color': 'Color',
        'modal.overlap.title': '🔍 Catchment Overlap',
        'modal.overlap.text': 'Compare the 400m catchments of the active route against another route.',
        'modal.overlap.compare': 'Compare against:',
        'modal.overlap.analyze': 'Analyze',
        'modal.matrix.title': '🔢 O-D Trip Matrix',
        'modal.matrix.text': 'Origin (rows) to Destination (columns) daily flows.',
        'modal.zero.title': 'Baseline — trip-rate band',
        'modal.zero.sub': 'The active scenario at low, central and high demand. Capacity reassignment included.',
        'modal.zero.diagnostics': 'Demand diagnostics',
        'modal.network.title': '🌐 Network Settings (Overpass Mirrors)',
        'modal.network.text': 'If the app cannot fetch OSM data, test the mirrors below. You can add your own custom Overpass endpoints to bypass local network blocks.',
        'modal.network.global': 'Global Mirrors (Synced)',
        'modal.network.testGlobal': 'Test Global Mirrors',
        'modal.network.saveFirebase': 'Save to Firebase',
        'modal.network.local': 'Local Overrides (Your Device)',
        'modal.network.add': 'Add',
        'modal.network.testLocal': 'Test Local Mirrors',
        'modal.network.saveLocal': 'Save Local Overrides',
        'ui.routesCountWord': { one: 'route', other: 'routes' },
        'ui.linksCountWord': { one: 'link', other: 'links' },
        'ui.stopCountWord': { one: 'stop', other: 'stops' },
        'ui.proposedRouteWord': { one: 'proposed route', other: 'proposed routes' },
        ...uiEntries(1)
    },

    ru: {
        // ── language toggle ───────────────────────────────────────────────
        'lang.toggleTitle': 'Сменить язык',

        // ── tab bar ───────────────────────────────────────────────────────
        'tab.barAria': 'Разделы рабочего пространства',
        'tab.map': '🗺️ Карта',
        'tab.routes': '🛣️ Маршруты',
        'tab.stops': '🚏 Остановки',
        'tab.vehicles': '🚌 Транспорт',
        'tab.places': '📍 Места',
        'tab.schemes': '🧩 Схемы',
        'tab.stats': '📊 Статистика',
        'tab.calibration': '⚖️ Калибровка',
        'tab.demandDistribution': '🧭 Распределение спроса',
        'tab.roles': '👥 Роли и пользователи',
        'tab.history': '📜 История',
        'tab.dictionary': '📖 Словарь',

        // ── scenario bar ──────────────────────────────────────────────────
        'scenario.region': 'Сценарий',
        'scenario.kicker': 'Базовый / сценарии',
        'scenario.selectAria': 'Выберите сценарий',
        'scenario.selectTitle': 'Выберите сохранённый сценарий',
        'scenario.switch': 'Переключить',
        'scenario.switchTitle': 'Загрузить входные данные выбранного сценария',
        'scenario.save': 'Сохранить',
        'scenario.saveTitle': 'Перезаписать активный сценарий текущими входными данными',
        'scenario.saveAs': 'Сохранить как…',
        'scenario.saveAsTitle': 'Сохранить текущие входные данные как новый сценарий',
        'scenario.delete': 'Удалить',
        'scenario.deleteTitle': 'Удалить выбранный сценарий',
        'scenario.rollback': 'Откатить',
        'scenario.rollbackTitle': 'Отменить последнее переключение или откат',
        'scenario.rateBand': 'Диапазон ставки',
        'scenario.rateBandTitle': 'Сравнить активный сценарий при низкой, средней и высокой ставке поездок',
        'scenario.noteDefault': 'Базовый — это эталонный день. Сохраните его, чтобы сдвинуть эталон; сценарии показывают разницу с ним.',
        'scenario.baseline': 'Базовый',
        'scenario.workingCopy': 'Рабочая копия',
        'scenario.noSaved': 'Сохранённых сценариев пока нет',
        'scenario.noteActive': 'Активен: {name}. Правки остаются в рабочей копии, пока вы не нажмёте «Сохранить». Сценарий хранит изменения маршрутов, расписания, парка, спроса, затрат и правил смен.',
        'scenario.noteBaselineSaved': 'Активен: Базовый. Нажмите «Сохранить», чтобы сдвинуть эталон; каждый сохранённый сценарий показывает разницу с ним.',
        'scenario.noteBaselineNoRef': 'Базовый — эталон ещё не сохранён. Сохраните Базовый, чтобы сравнивать сценарии с этим днём.',
        'scenario.noteWorkingCopy': 'Рабочая копия — сценарий не активен. Выберите Базовый или сохранённый сценарий и нажмите «Переключить»; «Сохранить» ничего не перезапишет, пока вы не выберете сценарий.',
        'scenario.rollbackPoint': 'Точка отката: {label}',
        'scenario.noRollbackPoint': 'Точки отката ещё нет',
        'scenario.msgSaved': 'Сохранено «{name}». Обычные правки автоматически сохраняются в рабочее пространство; нажмите «Сохранить», чтобы включить их в этот сценарий.',
        'scenario.msgBaselineUpdated': 'Базовый обновлён по входным данным на экране. Разница сценариев считается от него.',
        'scenario.msgNoActive': 'Сценарий не активен. Переключитесь на Базовый или сохранённый сценарий перед сохранением.',
        'scenario.msgUpdated': 'Обновлено «{name}».',
        'scenario.msgBaselineAlready': 'Базовый уже активен.',
        'scenario.msgAlreadyActive': 'Этот сценарий уже активен.',
        'scenario.msgBaselineCannotDelete': 'Базовый — это эталон, его нельзя удалить. Сохраните его, чтобы сдвинуть эталон.',
        'scenario.msgDeleted': 'Удалено «{name}».',
        'scenario.msgSwitched': 'Переключено на «{name}». Откатить можно в любой момент из панели сценариев.',
        'scenario.msgRolledBack': 'Выполнен откат к «{name}».',

        // ── sidebar: session and workspace ────────────────────────────────
        'sidebar.cloudSynced': '☁️ Облако синхронизировано',
        'sidebar.lockAllTitle': 'Заблокировать всё рабочее пространство',
        'sidebar.lockAll': '🔓 Заблокировать всё',
        'sidebar.locked': '🔒 Заблокировано',
        'sidebar.shareTitle': 'Скопировать ссылку доступа',
        'sidebar.share': '🔗 Поделиться',
        'sidebar.inviteTitle': 'Пригласить редактора',
        'sidebar.invite': '👥 Пригласить',
        'sidebar.viewer': '👤 Наблюдатель',
        'sidebar.switchAccountTitle': 'Перейти на аккаунт с email',
        'sidebar.logIn': 'Войти',
        'sidebar.logOut': 'Выйти',
        'sidebar.popError': '⚠️ Данные о населении не загрузились. Показаны примерные значения — не опирайтесь на эти числа.',
        'sidebar.voronoiPending': { one: 'точка ожидает уточнения местоположения', few: 'точки ожидают уточнения местоположения', many: 'точек ожидают уточнения местоположения', other: 'точки ожидают уточнения местоположения' },
        'sidebar.showing': 'Показано:',
        'sidebar.recalculate': '↻ Пересчитать',
        'sidebar.recalculateTitle': 'Очистить кэш и пересчитать модель по текущим данным',
        'sidebar.recalculating': '↻ Пересчёт…',
        'sidebar.workspace': 'Рабочее пространство:',
        'sidebar.renameWorkspaceTitle': 'Переименовать рабочее пространство',
        'sidebar.forkWorkspaceTitle': 'Создать копию текущего рабочего пространства',
        'sidebar.newWorkspaceTitle': 'Создать пустое рабочее пространство',
        'sidebar.deleteWorkspaceTitle': 'Удалить текущее рабочее пространство',
        'sidebar.exportTitle': 'Скачать резервную копию JSON',
        'sidebar.export': '⬇️ Экспорт',
        'sidebar.importTitle': 'Загрузить резервную копию JSON',
        'sidebar.import': '⬆️ Импорт',
        'sidebar.workspaceSize': 'Размер рабочего пространства',
        'sidebar.advanced': 'Дополнительно / Вставить ID',
        'sidebar.clickToCopy': 'Нажмите, чтобы скопировать',
        'sidebar.pasteIdPlaceholder': 'Вставьте ID рабочего пространства',
        'sidebar.loadId': 'Загрузить ID',

        // ── sidebar: map settings ─────────────────────────────────────────
        'sidebar.colorMode': 'Цветовая схема:',
        'sidebar.colorFlow': 'Загрузка по потоку',
        'sidebar.colorRoute': 'Цвет маршрута',
        'sidebar.catchments': 'Показать зоны 400 м',
        'sidebar.inventory': 'Показать все остановки',
        'sidebar.gridLayer': 'Слой сетки:',
        'sidebar.alignGrid': '📐 Выровнять сетку',
        'sidebar.networkSettings': '🌐 Настройки сети',

        // ── sidebar: grid layer options ───────────────────────────────────
        'grid.none': 'Нет',
        'grid.groupPopulation': 'Население',
        'grid.pop': 'Население GHSL',
        'grid.groupTotalPoi': 'Все POI',
        'grid.poiTotal': 'Притяжение всех POI',
        'grid.poiTotalRaw': 'Число POI без весов',
        'grid.groupCategory': 'Притяжение по категориям',
        'grid.poiOffice': 'Офисы',
        'grid.poiRetail': 'Торговля',
        'grid.poiFactory': 'Производство',
        'grid.poiHealth': 'Здравоохранение',
        'grid.poiEdu': 'Образование',
        'grid.poiPark': 'Парки',
        'grid.poiCulture': 'Культура',
        'grid.poiTransport': 'Транспорт',
        'grid.groupLandUse': 'Землепользование',
        'grid.poiResidential': 'Доля жилья',
        'grid.groupDemandZones': 'Зоны спроса',
        'grid.demandTripOrigin': 'Отправления поездок (генерация, поездок/км²)',
        'grid.demandTripDestination': 'Назначения поездок (притяжение, поездок/км²)',
        'grid.demandTripDensity': 'Плотность поездок (всего, отправления + назначения, поездок/км²)',
        'grid.demandPartners': 'Пары зон (нажмите на зону)',
        'grid.groupDemandModel': 'Модель спроса',
        'grid.places': 'Места (набор назначений)',

        // ── sidebar: editing modes and route editor ───────────────────────
        'sidebar.modeDefault': '🖱️ Обычный',
        'sidebar.modeAddStopTitle': 'Добавить остановку кликом по карте. Новая остановка войдёт в активный маршрут, только если вы выбрали этот маршрут сами.',
        'sidebar.modeAddStop': '📍 Добавить остановку',
        'sidebar.modeMoveStopTitle': 'Перетащите остановку, чтобы переместить её. Вне этого режима остановки не перетаскиваются, поэтому сеть нельзя случайно сдвинуть на уменьшенной карте.',
        'sidebar.modeMoveStop': '🖱️ Двигать остановку',
        'sidebar.modeInspectGrid': '🔍 Просмотр сетки',
        'sidebar.deselectRouteTitle': 'Снять выбор маршрута',
        'sidebar.addOperator': '➕ Добавить перевозчика',
        'sidebar.operatorsRoutes': 'Перевозчики и маршруты',
        'sidebar.editActiveRoute': '✏️ Редактирование активного маршрута',
        'sidebar.manageStops': 'Управление остановками',
        'sidebar.manageStopsHint': 'Перетащите остановку, чтобы изменить порядок · карандаш — переименовать · таблица ниже меняет ручное время ОДНОГО участка, а не всего маршрута. Нагрузки здесь намеренно не показаны: этот список нужен для правки, а нагрузки по участкам смотрите в «Маршруты › Нагрузка участков».',
        'sidebar.colSegment': 'Участок',
        'sidebar.colKm': 'Км',
        'sidebar.colKmTitle': 'Длина участка по прямой, по координатам остановок',
        'sidebar.clearRoute': '🧹 Очистить текущий маршрут',
        'sidebar.retryOsm': '🔄 Повторить загрузку данных OSM',
        'sidebar.retryOsmCount': '🔄 Повторить загрузку данных OSM ({count})',
        'sidebar.retrying': '🔄 Повтор ({done}/{total})…',
        'sidebar.stopRetrying': '⏹ Остановить повтор ({done}/{total})…',
        'sidebar.deleteOperatorTitle': 'Удалить перевозчика',
        'sidebar.forkProposedTitle': 'Создать предлагаемый маршрут',
        'sidebar.deleteProposedTitle': 'Удалить предлагаемый маршрут',
        'sidebar.routeModeTitle': 'Вид маршрута: {mode}',
        'sidebar.bottomHint': 'Восемь вкладок рядом с этой панелью — это Карта, Маршруты, Остановки, Транспорт, Места, Статистика, Калибровка и Распределение спроса. Туда перенесены все разделы, у которых раньше были кнопки-ярлыки: модели транспорта и парк — в «Транспорт», калибровка (модель, пассажиропоток, замеры) — в «Калибровку», провозная способность и обслуживание маршрутов — в «Маршруты», диагностика спроса — в «Статистику», дни и время поездок — в «Распределение спроса». Боковая панель редактирует; вкладки показывают, что модель посчитала по этим правкам. Место выводится из своих остановок, поэтому его правят через них. Настройки сети по-прежнему открываются здесь как окно.',

        // ── sidebar: clock and vehicles ───────────────────────────────────
        'sim.clock': 'Время',
        'sim.timeTitle': 'Минута, на которую отвечают все видимые маршруты',
        'sim.stepTitle': 'Шаг вперёд на 5 минут',
        'sim.toggleTitle': 'Показать транспорт всех включённых маршрутов на это время',
        'sim.vehiclesOff': '🚌 Транспорт: выкл',
        'sim.vehiclesOn': '🚌 Транспорт: вкл',
        'sim.off': 'Выкл. Карта показывает маршруты, а не транспорт.',
        'sim.noRoutesOn': 'Нет включённых маршрутов — рисовать нечего.',
        'sim.noVehicleAt': 'В {time} на линии нет транспорта.',
        'sim.onRoad': { other: 'На линии: <b>{count}</b> ТС на {routes} в <b>{time}</b>.' },
        'sim.routesCount': { one: '{count} маршрут', few: '{count} маршрута', many: '{count} маршрутов', other: '{count} маршрута' },
        'sim.routesPrepositional': { one: '{count} маршруте', few: '{count} маршрутах', many: '{count} маршрутах', other: '{count} маршрутах' },
        'sim.noService': 'Для {routes} не задано расписание, поэтому эти маршруты ничего не показывают.',
        'sim.loadBands': 'Цвет кружка — уровень загрузки: зелёный 1–3, оранжевый 4, красный 5. Серый контур — число пассажиров на эту минуту неизвестно. Наведите на кружок, чтобы увидеть число в салоне и вместимость, с которой оно сравнивается.',
        'sim.noLevel': { other: ' Без назначенного транспорта: {count} — число пассажиров есть, уровень не определён.' },
        'sim.unknown': { other: ' Без расчёта на эту минуту: {count} — числа нет.' },
        'sim.mapNotReady': 'Карта ещё не готова, поэтому транспорт пока не нарисован.',

        // ── animation card (sidebar) ──────────────────────────────────────
        'anim.ariaLabel': 'Анимация транспорта: расписание и кинематика',
        'anim.title': 'Анимация транспорта',
        'anim.attribution': 'расписание + кинематика — расчётные позиции',
        'anim.attributionTitle': 'Точка — это рейс по расписанию, который движется с указанной скоростью по геометрии маршрута. Нагрузок, посадок и выдуманного транспорта нет: посадки появятся вместе с моделью спроса (2.4.3/2.4.4).',
        'anim.play': '▶ Запуск',
        'anim.pause': '⏸ Пауза',
        'anim.playTitle': 'Запустить день вперёд ({speed} минут расписания в секунду).',
        'anim.filterAria': 'Маршруты для анимации',
        'anim.filterTitle': 'Выберите маршруты для анимации: любую комбинацию или набор по перевозчику, виду транспорта или коридору',
        'anim.filterPickerAria': 'Выбор маршрутов',
        'anim.filterSearchAria': 'Найти маршрут',
        'anim.filterSearchPlaceholder': 'Найти маршрут',
        'anim.filterDone': 'Готово',
        'anim.filterNone': 'Нет маршрутов',
        'anim.filterCount': { other: 'Выбрано маршрутов: {count}' },
        'anim.filterPresets': 'Быстрый выбор',
        'anim.filterOperators': 'Перевозчики',
        'anim.filterModes': 'Виды транспорта',
        'anim.filterCorridors': 'Коридоры',
        'anim.filterNoOperator': 'Без перевозчика',
        'anim.filterEmpty': 'Для этого типа дня не включено ни одного маршрута.',
        'anim.noSelectedMessage': 'Для этой анимации не выбрано ни одного маршрута. Выберите один или несколько маршрутов в списке.',
        'anim.scrubAria': 'Минута рабочего дня',
        'anim.windowTitle': 'Окно, которое проходит эта анимация.',
        'anim.windowClippedTitle': 'Выбранное окно переходит через полночь и обрезано в 24:00: рабочий день — один циферблат.',
        'anim.filterAll': 'Все маршруты ({n})',
        'anim.filterCorridor': 'Коридор «{name}» ({count})',
        'anim.runNote': { other: 'Рейсов: {count} · окно {window} · метки — границы рейсов' },
        'anim.runNoteTitle': '{note}. Каждая метка на полосе — граница РЕЙСА (отправление и прибытие), а не автобус; какой транспорт работает на рейсе — это раздел 2.5.0 (смены).',
        'anim.noRoutesMessage': 'Нет включённых маршрутов — анимировать нечего. Включите маршрут в боковой панели.',
        'anim.clipNote': ' Выбранное окно переходит через полночь и обрезано в 24:00: рабочий день — один циферблат, поэтому остаток окна не анимируется.',
        'anim.failedOne': ' Не удалось построить маршрут: {list}.',
        'anim.failedMany': ' Не удалось построить маршруты ({n}): {list}.',
        'anim.noServiceMessage': 'Для {list} не задано расписание, поэтому отправлений для анимации нет.{failed}{clip}',
        'anim.noServiceShort': 'Для {list} не задано расписание.',
        'anim.noDeparturesMessage': 'В окне {window} нет отправлений по этим маршрутам.{who}{failed}{clip}',
        'anim.outsideWindowMessage': 'Часы показывают <b>{clock}</b> — это вне окна анимации ({window}). Ползунок стоит у края окна; «Запуск» начнёт с {start}. Цветные круги на карте идут по тем же часам.{clip}',
        'anim.outsideStatsNote': 'Полоса проходит только своё окно; часы и цветные круги на карте им не ограничены.',
        'anim.noVehiclesMessage': { other: 'В {clock} на линии нет транспорта. Рейсов в окне {window}: {count}.{clip}' },
        'anim.routesCount': { other: 'маршрутов: {count}' },
        'anim.showingHead': { other: 'Расчётных позиций транспорта: <b>{count}</b> в <b>{clock}</b> на {routes}. Цветные круги на карте показывают их, только пока включён переключатель <b>Транспорт</b>.' },
        'anim.capped': 'Показано {capped} при пределе панели {cap}.',
        'anim.filterNote': 'Фильтр сужает только счёт и метки этой полосы; цветные круги на карте следуют переключателям маршрутов в боковой панели.',
        'anim.statsNote': 'Панель не рисует собственный транспорт: цветные круги на карте идут по тем же часам, а круг — это рейс по расписанию, а не нагрузка.',

        // ── period selector (sidebar) ─────────────────────────────────────
        'period.wholeDay': 'Весь день',
        'period.wholeDayTitle': 'Весь день одним числом',
        'period.noteDailyHtml': 'Все четыре окна вместе · <b>{n}</b> пассажиров в день',
        'period.noteDaily': 'Выбран весь день.',
        'period.ridersHtml': ' · <b>{n}</b> пассажиров в этом окне',
        'period.solvedIn': ' · расчёт занял {ms} мс для этого окна',
        'period.tailNote': 'Выбор маршрута следует отправлениям этого окна; данные за день не меняются.',

        // ── roles and session ─────────────────────────────────────────────
        'role.owner': 'Владелец пространства',
        'role.editor': 'Редактор',
        'role.overwatch': 'Надзор',
        'role.viewer': 'Наблюдатель',
        'role.app_owner': 'Владелец приложения',
        'role.planner': 'Планировщик',
        'role.collector': 'Сборщик данных',
        'role.guestViewer': 'Гость',
        'role.readOnly': '👁️ Только чтение',
        'role.readOnlyGuest': '👁️ Только чтение — вы гость. Нажмите «Войти», если владелец выдал роль вашему аккаунту.',
        'role.readOnlyNoWorkspace': '👁️ Только чтение — гость. Откройте ссылку на общее рабочее пространство, чтобы посмотреть план.',

        // ── storage meter ─────────────────────────────────────────────────
        'storage.last': 'Последнее действие: {source}.',
        'storage.sourceSaved': 'сохранено',
        'storage.sourceLoaded': 'загружено',
        'storage.sourceLocalBackup': 'локальная копия',

        // ── data labels (modes, categories, period names, dev banner) ─────
        'mode.bus': 'Автобус',
        'serviceMode.timetable': 'расписание',
        'serviceMode.basic': 'базовый',
        'serviceMode.fleet': 'парк',
        'serviceMode.headway': 'интервал',
        'mode.trolleybus': 'Троллейбус',
        'mode.tram': 'Трамвай',
        'mode.railroad': 'Железная дорога',
        'mode.subway': 'Метро',
        'mode.ferry': 'Паром',
        'sidebar.categoryCurrent': 'действующий',
        'sidebar.categoryProposed': 'предлагаемый',
        'period.am': 'Утренний пик',
        'period.day': 'День',
        'period.pm': 'Вечерний пик',
        'period.night': 'Ночь',
        'banner.testMode': '🧪 ТЕСТОВЫЙ РЕЖИМ — облачная синхронизация отключена.',

        // ── auth dialog ───────────────────────────────────────────────────
        'auth.title': '🔐 Вход в облачную синхронизацию',
        'auth.intro': 'Войдите, чтобы сохранять маршруты и открывать их на разных устройствах.',
        'auth.email': 'Email',
        'auth.password': 'Пароль',
        'auth.logIn': 'Войти',
        'auth.guest': 'Продолжить как наблюдатель (гость)',
        'auth.loggingIn': 'Вход...',
        'auth.signingInViewer': 'Вход как наблюдатель...',
        'auth.error': 'Ошибка: {message}',

        // ── shared modal words ────────────────────────────────────────────
        'modal.cancel': 'Отмена',
        'modal.close': 'Закрыть',
        'modal.apply': 'Применить',

        // ── modals ────────────────────────────────────────────────────────
        'modal.path.title': '🔀 Выбор пути соединения',
        'modal.path.intro': 'Найдено несколько путей между',
        'modal.path.and': 'и',
        'modal.path.choose': 'Выберите, как их соединить:',
        'modal.path.confirm': 'Подтвердить выбор',
        'modal.review.title': '⚠️ Нужно проверить участок',
        'modal.review.text': 'Остановка на этом участке сдвинута больше чем на 50 метров. Подтвердить автоматически построенный путь по дорогам или открыть редактор и поправить его вручную?',
        'modal.review.osrm': 'Подтвердить OSRM',
        'modal.review.edit': 'Открыть редактор',
        'modal.grid.title': '📐 Выравнивание сетки',
        'modal.grid.text': 'Сдвигайте выбранную сетку, пока она не совпадёт с дорогами.',
        'modal.grid.target': 'Целевая сетка:',
        'modal.grid.pop': 'Сетка населения (GHSL)',
        'modal.grid.baseline': 'Базовая сетка POI',
        'modal.grid.offsetX': 'Сдвиг X (долгота)',
        'modal.grid.offsetY': 'Сдвиг Y (широта)',
        'modal.grid.zero': 'Сбросить сдвиг',
        'modal.route.number': 'Номер маршрута',
        'modal.route.name': 'Название маршрута (необязательно)',
        'modal.route.namePlaceholder': 'Например: Аэроэкспресс',
        'modal.route.mode': 'Вид транспорта',
        'modal.newRoute.title': '➕ Новый маршрут',
        'modal.newRoute.create': 'Создать',
        'modal.routeSettings.title': '⚙️ Настройки маршрута',
        'modal.routeSettings.customLine': 'Своя линия (геометрия пути)',
        'modal.routeSettings.editLine': 'Изменить линию',
        'modal.routeSettings.category': 'Категория',
        'modal.routeSettings.current': 'Действующий',
        'modal.routeSettings.proposed': 'Предлагаемый',
        'modal.routeSettings.scope': 'Тип маршрута',
        'modal.routeSettings.municipal': 'Муниципальный',
        'modal.routeSettings.intermunicipal': 'Межмуниципальный',
        'modal.routeSettings.operator': 'Перевозчик',
        'modal.routeSettings.color': 'Цвет',
        'modal.overlap.title': '🔍 Пересечение зон охвата',
        'modal.overlap.text': 'Сравните зоны охвата 400 м активного маршрута с другим маршрутом.',
        'modal.overlap.compare': 'Сравнить с:',
        'modal.overlap.analyze': 'Сравнить',
        'modal.matrix.title': '🔢 Матрица поездок O-D',
        'modal.matrix.text': 'Суточные потоки от отправления (строки) к назначению (столбцы).',
        'modal.zero.title': 'Базовый — диапазон ставки поездок',
        'modal.zero.sub': 'Активный сценарий при низком, среднем и высоком спросе. С перераспределением по вместимости.',
        'modal.zero.diagnostics': 'Диагностика спроса',
        'modal.network.title': '🌐 Настройки сети (зеркала Overpass)',
        'modal.network.text': 'Если приложение не может загрузить данные OSM, проверьте зеркала ниже. Можно добавить свои адреса Overpass, чтобы обойти локальные сетевые блокировки.',
        'modal.network.global': 'Общие зеркала (синхронизируются)',
        'modal.network.testGlobal': 'Проверить общие зеркала',
        'modal.network.saveFirebase': 'Сохранить в Firebase',
        'modal.network.local': 'Локальные переопределения (ваше устройство)',
        'modal.network.add': 'Добавить',
        'modal.network.testLocal': 'Проверить локальные зеркала',
        'modal.network.saveLocal': 'Сохранить локальные переопределения',
        'ui.routesCountWord': { one: 'маршрут', few: 'маршрута', many: 'маршрутов', other: 'маршрута' },
        'ui.linksCountWord': { one: 'связь', few: 'связи', many: 'связей', other: 'связи' },
        'ui.stopCountWord': { one: 'остановка', few: 'остановки', many: 'остановок', other: 'остановки' },
        'ui.proposedRouteWord': { one: 'предлагаемый маршрут', few: 'предлагаемых маршрута', many: 'предлагаемых маршрутов', other: 'предлагаемых маршрута' },
        ...uiEntries(2)
    }
};

// Snapshots before any browser-saved edits: the dictionary tab restores these on Reset.
const _baseDictionary = { en: { ...DICTIONARY.en }, ru: { ...DICTIONARY.ru } };
const _baseUiPairs = new Map(UI_PAIRS.map((pair) => [pair[0], [pair[1], pair[2]]]));
const _uiPairByKey = new Map(UI_PAIRS.map((pair) => [pair[0], pair]));
const _uiOwnerByKey = new Map(UI_PAIRS.map((pair) => [pair[0], pair[3] || 'auto']));
const OVERRIDES_KEY = 'ufa.i18n.overrides';

let _language = DEFAULT_LANGUAGE;

function storageGet() {
    try {
        if (typeof localStorage === 'undefined') return null;
        return localStorage.getItem(STORAGE_KEY);
    } catch (_) { return null; }
}

function storageSet(value) {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, value);
    } catch (_) { /* private mode */ }
}

function normalizeLanguage(lang) {
    return LANGUAGES.includes(lang) ? lang : DEFAULT_LANGUAGE;
}

/** The language the UI is currently showing. */
export function getLanguage() {
    return _language;
}

/**
 * Plural category of a count in a language. Uses Intl.PluralRules: Russian gets one / few / many /
 * other (1 маршрут, 2 маршрута, 5 маршрутов), English gets one / other. A plain `n === 1` fallback
 * keeps the module usable where Intl.PluralRules is missing.
 */
export function pluralCategory(lang, count) {
    const n = Number(count);
    if (!Number.isFinite(n)) return 'other';
    try {
        if (typeof Intl !== 'undefined' && typeof Intl.PluralRules === 'function') {
            return new Intl.PluralRules(lang === 'ru' ? 'ru-RU' : 'en-US').select(n);
        }
    } catch (_) { /* fall through */ }
    return n === 1 ? 'one' : 'other';
}

// A dictionary entry is either a string or a plural object { one, few, many, other }. The category
// is chosen from `count`; a missing category falls back to `other`.
function pluralForm(entry, lang, count) {
    if (entry == null) return undefined;
    if (typeof entry === 'string') return entry;
    if (typeof entry !== 'object') return undefined;
    const category = pluralCategory(lang, count);
    if (typeof entry[category] === 'string') return entry[category];
    if (typeof entry.other === 'string') return entry.other;
    return undefined;
}

/** Look up one key. `params` fills `{count}`, `{name}`, ... placeholders. Missing text falls back to English. */
export function t(key, params) {
    const table = DICTIONARY[_language] || DICTIONARY.en;
    const count = params && params.count !== undefined ? params.count : undefined;
    let text = pluralForm(table[key], _language, count);
    if (text === undefined) text = pluralForm(DICTIONARY.en[key], 'en', count);
    if (text === undefined) {
        // A plural entry that has no form for this count and no `other` still shows something.
        const raw = table[key] !== undefined ? table[key] : DICTIONARY.en[key];
        if (typeof raw === 'string') text = raw;
        else if (raw && typeof raw === 'object') text = DICTIONARY.en[key];
    }
    if (text === undefined) return key;
    if (typeof text !== 'string') text = pluralForm(text, 'en', count) || String(text);
    if (params) {
        text = text.replace(/\{(\w+)\}/g, (match, name) => (
            params[name] !== undefined && params[name] !== null ? String(params[name]) : match
        ));
    }
    return text;
}

/** Plural lookup: `tp('key', count, params)` picks the form for `count` and fills `{count}`. */
export function tp(key, count, params) {
    return t(key, { ...(params || {}), count });
}

/** Keys that have English text but no Russian text (or the other way round). */
export function missingKeys(lang = 'ru') {
    const other = lang === 'ru' ? 'en' : 'ru';
    const table = DICTIONARY[lang] || {};
    const otherTable = DICTIONARY[other] || {};
    const isEmpty = (value) => value === '' || value === null
        || (value && typeof value === 'object' && !Object.values(value).some((form) => typeof form === 'string' && form !== ''));
    return Object.keys(otherTable).filter((key) => !Object.prototype.hasOwnProperty.call(table, key) || isEmpty(table[key]));
}

/** Placeholder names used in a dictionary entry (all plural forms together). */
export function placeholdersOf(entry) {
    const texts = typeof entry === 'string' ? [entry] : (entry && typeof entry === 'object' ? Object.values(entry) : []);
    const names = new Set();
    for (const text of texts) {
        if (typeof text !== 'string') continue;
        for (const match of text.matchAll(/\{(\w+)\}/g)) names.add(match[1]);
    }
    return [...names].sort();
}

/** Fill every element under `root` that carries a data-i18n* attribute. */
export function applyI18n(root) {
    const doc = root || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
    let count = 0;
    doc.querySelectorAll('[data-i18n]').forEach((el) => {
        el.textContent = t(el.getAttribute('data-i18n'));
        count++;
    });
    doc.querySelectorAll('[data-i18n-html]').forEach((el) => {
        el.innerHTML = t(el.getAttribute('data-i18n-html'));
        count++;
    });
    doc.querySelectorAll('[data-i18n-title]').forEach((el) => {
        el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
        count++;
    });
    doc.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
        el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
        count++;
    });
    doc.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
        el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria-label')));
        count++;
    });
    doc.querySelectorAll('[data-i18n-label]').forEach((el) => {
        el.setAttribute('label', t(el.getAttribute('data-i18n-label')));
        count++;
    });
    return count;
}

// ── UI phrase index: one table, one owner per phrase ───────────────────────────
// Ownership rule (also written in i18nUI.js): a pair in UI_PAIRS has exactly one owner in its
// optional fourth field:
//   'code'   — code calls it by key (t()/tp()) or through translateUi(); the DOM pass ignores it;
//   'markup' — static markup binds it with data-i18n* and applyI18n() paints it; the DOM pass
//              ignores its subtree and its phrase;
//   absent   — auto-owned: only the DOM pass matches the English phrase in raw HTML/text/attrs.
// Both lookups share one index builder and one recursive matcher, so patterns and placeholders
// behave the same for code and for the DOM pass. No phrase is translated by two owners.
const _escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function _buildUiIndex(owned) {
    const exact = new Map();
    const patterns = [];
    for (const entry of UI_PAIRS) {
        if (!owned(entry)) continue;
        const [, en, ru] = entry;
        // Plural entries are called through t()/tp(); a phrase index only holds plain strings.
        if (typeof en !== 'string' || typeof ru !== 'string') continue;
        const norm = normalizePhrase(en);
        if (!/\{\w+\}/.test(norm)) { exact.set(norm, ru); continue; }
        const names = [];
        // Numeric/short fields capture one token, so a short phrase like "{a} of {b}" cannot
        // swallow a whole sentence. Word fields (names, days, stops) capture across spaces.
        const token = /^(?:a|b|shown|total|count|min|max|percent|n|worst|trip|chosen|waves|hours|km|stand|first|last|time|arrive|depart|date|clock)$/;
        const body = norm.split(/(\{\w+\})/).map((part) => {
            const m = /^\{(\w+)\}$/.exec(part);
            if (m) { names.push(m[1]); return token.test(m[1]) ? '([^ ]+)' : '(.+?)'; }
            return _escapeRe(part);
        }).join('');
        patterns.push({ re: new RegExp('^' + body + '$'), names, ru });
    }
    return { exact, patterns };
}
let _uiAll = _buildUiIndex(() => true);
let _uiAuto = _buildUiIndex((entry) => !entry[3]);
function _uiLookup(index, phrase, depth = 0) {
    const norm = normalizePhrase(phrase);
    const exact = index.exact.get(norm);
    if (exact !== undefined) return exact;
    for (const p of index.patterns) {
        const m = p.re.exec(norm);
        if (!m) continue;
        let out = p.ru;
        p.names.forEach((name, i) => {
            // A captured clause may itself be a phrase with its own pair (a list, a verdict word).
            const nested = depth < 3 ? _uiLookup(index, m[i + 1], depth + 1) : null;
            out = out.split('{' + name + '}').join(nested || m[i + 1]);
        });
        return out;
    }
    return null;
}

// ── Saved phrase edits (Dictionary tab, cached in this browser) ──────────────────
function readOverrideStore() {
    try {
        if (typeof localStorage === 'undefined') return {};
        const raw = localStorage.getItem(OVERRIDES_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) { return {}; }
}

function writeOverrideStore(store) {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(OVERRIDES_KEY, JSON.stringify(store || {}));
    } catch (_) { /* private mode */ }
}

function rebuildUiIndexes() {
    _uiAll = _buildUiIndex(() => true);
    _uiAuto = _buildUiIndex((entry) => !entry[3]);
}

function applyDictionaryEntry(key, en, ru) {
    if (typeof _baseDictionary.en[key] !== 'string' || typeof _baseDictionary.ru[key] !== 'string') return false;
    DICTIONARY.en[key] = en;
    DICTIONARY.ru[key] = ru;
    const pair = _uiPairByKey.get(key);
    if (pair) { pair[1] = en; pair[2] = ru; }
    return true;
}

function applySavedDictionaryOverrides() {
    const store = readOverrideStore();
    let changed = false;
    for (const [key, value] of Object.entries(store)) {
        if (!Array.isArray(value) || value.length < 2) continue;
        const [en, ru] = value;
        if (typeof en !== 'string' || typeof ru !== 'string') continue;
        if (applyDictionaryEntry(key, en, ru)) changed = true;
    }
    if (changed) rebuildUiIndexes();
}

/** Every dictionary key with its current English and Russian text, for the Dictionary tab. */
export function dictionaryEntries() {
    const keys = [...new Set([...Object.keys(DICTIONARY.en), ...Object.keys(DICTIONARY.ru)])].sort();
    return keys.map((key) => {
        const en = DICTIONARY.en[key];
        const ru = DICTIONARY.ru[key];
        const plural = (en && typeof en === 'object') || (ru && typeof ru === 'object');
        const owner = _uiOwnerByKey.get(key) || 'base';
        return { key, en, ru, plural, owner, editableEn: !plural && owner !== 'auto', editableRu: !plural };
    });
}

/** Check edits from the Dictionary tab. Returns clean entries or the first error. */
export function validateDictionaryEdits(changes) {
    if (!Array.isArray(changes)) return { ok: true, entries: [] };
    const entries = [];
    for (const change of changes) {
        const key = change && typeof change.key === 'string' ? change.key : '';
        const en = change && typeof change.en === 'string' ? change.en.trim() : '';
        const ru = change && typeof change.ru === 'string' ? change.ru.trim() : '';
        const baseEn = _baseDictionary.en[key];
        const baseRu = _baseDictionary.ru[key];
        // Only plain base strings are editable; plural entries follow the shipped table.
        if (!key || typeof baseEn !== 'string' || typeof baseRu !== 'string') return { ok: false, code: 'bad-key', key };
        // Auto-owned English comes from page text. Only the Russian side can change.
        const autoOwned = _uiOwnerByKey.get(key) === 'auto';
        if (autoOwned && en !== baseEn.trim()) return { ok: false, code: 'readonly', key };
        const storedEn = autoOwned ? baseEn : en;
        if (!storedEn || !ru) return { ok: false, code: 'empty', key };
        if (placeholdersOf(storedEn).join(',') !== placeholdersOf(ru).join(',')) {
            return { ok: false, code: 'placeholder', key };
        }
        entries.push({ key, en: storedEn, ru });
    }
    return { ok: true, entries };
}

/** Current saved edits as a Firestore-ready { en, ru } map. */
export function dictionaryOverrides() {
    const store = readOverrideStore();
    const en = {};
    const ru = {};
    for (const [key, value] of Object.entries(store)) {
        if (!Array.isArray(value) || value.length < 2) continue;
        if (typeof _baseDictionary.en[key] !== 'string' || typeof _baseDictionary.ru[key] !== 'string') continue;
        if (typeof value[0] !== 'string' || typeof value[1] !== 'string') continue;
        en[key] = value[0];
        ru[key] = value[1];
    }
    return { en, ru };
}

/** The override map that saving these edits would produce, without saving anything. */
export function previewDictionaryOverrides(changes) {
    const result = validateDictionaryEdits(changes);
    if (!result.ok) return result;
    const overrides = dictionaryOverrides();
    for (const { key, en, ru } of result.entries) {
        if (en === _baseDictionary.en[key] && ru === _baseDictionary.ru[key]) {
            delete overrides.en[key];
            delete overrides.ru[key];
        } else {
            overrides.en[key] = en;
            overrides.ru[key] = ru;
        }
    }
    return { ok: true, count: result.entries.length, overrides };
}

function restoreDictionaryBaseline(store) {
    for (const key of Object.keys(store)) {
        const baseEn = _baseDictionary.en[key];
        const baseRu = _baseDictionary.ru[key];
        if (typeof baseEn !== 'string' || typeof baseRu !== 'string') continue;
        DICTIONARY.en[key] = baseEn;
        DICTIONARY.ru[key] = baseRu;
        const pair = _uiPairByKey.get(key);
        if (pair) {
            const base = _baseUiPairs.get(key);
            pair[1] = base ? base[0] : baseEn;
            pair[2] = base ? base[1] : baseRu;
        }
    }
}

/** Replace the saved edits with a { en, ru } map and repaint the screen. */
export function applyDictionaryOverrides(data) {
    const old = readOverrideStore();
    restoreDictionaryBaseline(old);
    const store = {};
    const en = data && data.en && typeof data.en === 'object' && !Array.isArray(data.en) ? data.en : {};
    const ru = data && data.ru && typeof data.ru === 'object' && !Array.isArray(data.ru) ? data.ru : {};
    for (const key of Object.keys(en)) {
        if (typeof _baseDictionary.en[key] !== 'string' || typeof _baseDictionary.ru[key] !== 'string') continue;
        if (typeof en[key] !== 'string' || typeof ru[key] !== 'string') continue;
        const autoOwned = _uiOwnerByKey.get(key) === 'auto';
        const storedEn = autoOwned ? _baseDictionary.en[key] : en[key];
        if (!storedEn.trim() || !ru[key].trim()) continue;
        if (placeholdersOf(storedEn).join(',') !== placeholdersOf(ru[key]).join(',')) continue;
        store[key] = [storedEn, ru[key]];
    }
    writeOverrideStore(store);
    for (const [key, value] of Object.entries(store)) applyDictionaryEntry(key, value[0], value[1]);
    rebuildUiIndexes();
    if (typeof document !== 'undefined') setLanguage(getLanguage());
    return Object.keys(store).length;
}

export function dictionaryOverridesCount() {
    return Object.keys(dictionaryOverrides().en).length;
}

applySavedDictionaryOverrides();

/** Translate one complete English UI phrase from UI_PAIRS; returns it unchanged when English is
 *  active or no pair matches. Code uses this for engine/data phrases; the DOM pass uses the
 *  auto-owned index, which holds every pair not owned by code or static markup. */
export function translateUi(text) {
    if (_language === 'en' || text == null) return text;
    const ru = _uiLookup(_uiAll, String(text));
    return ru === null ? text : ru;
}

const _l10nOriginals = new Map(); // node -> { text } or { attrs }
const _L10N_ATTRS = ['title', 'placeholder', 'aria-label'];
let _l10nObserver = null;

function normalizePhrase(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

// data-i18n* owns its element and subtree; exit early there.
function isExcludedFromL10n(el) {
    return !el || !el.closest || Boolean(el.closest('[data-i18n],[data-i18n-html]'));
}

function localizeTextNode(node) {
    if (!node || node.nodeType !== 3) return false;
    const parent = node.parentElement;
    if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|CODE|PRE|TEXTAREA)$/.test(parent.tagName)) return false;
    if (isExcludedFromL10n(parent)) return false;
    const raw = node.nodeValue;
    if (!raw || !raw.trim()) return false;
    const ru = _uiLookup(_uiAuto, raw);
    if (!ru) return false;
    if (!_l10nOriginals.has(node)) _l10nOriginals.set(node, { text: raw });
    const m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
    const next = (m ? m[1] : '') + ru + (m ? m[3] : '');
    if (node.nodeValue !== next) node.nodeValue = next;
    return true;
}

function localizeAttributes(el) {
    if (!el || el.nodeType !== 1) return 0;
    if (isExcludedFromL10n(el)) return 0;
    let count = 0;
    let entry = _l10nOriginals.get(el);
    for (const attr of _L10N_ATTRS) {
        if (el.hasAttribute('data-i18n-' + attr)) continue;
        const current = el.getAttribute(attr);
        if (!current) continue;
        const ru = _uiLookup(_uiAuto, current);
        if (!ru) continue;
        if (!entry) { entry = { attrs: {} }; _l10nOriginals.set(el, entry); }
        if (!entry.attrs) entry.attrs = {};
        if (!(attr in entry.attrs)) entry.attrs[attr] = current;
        if (current !== ru) el.setAttribute(attr, ru);
        count++;
    }
    return count;
}

function restoreLocalized() {
    for (const [node, original] of _l10nOriginals) {
        if (!node || !node.isConnected) continue;
        if (original.text != null) node.nodeValue = original.text;
        for (const [attr, value] of Object.entries(original.attrs || {})) node.setAttribute(attr, value);
    }
    _l10nOriginals.clear();
}

/** Translate matching text nodes and attributes under root (Russian), or restore English. */
export function localizeTree(root) {
    if (typeof document === 'undefined') return 0;
    if (_language === 'en') { restoreLocalized(); return 0; }
    const scope = root || document.body;
    if (!scope) return 0;
    if (scope.nodeType === 3) return localizeTextNode(scope) ? 1 : 0;
    let count = scope.nodeType === 1 ? localizeAttributes(scope) : 0;
    let walker = null;
    try { walker = document.createTreeWalker(scope, 1 | 4); } catch (_) { walker = null; }
    let node = walker ? walker.nextNode() : null;
    while (node) {
        if (node.nodeType === 3) {
            if (localizeTextNode(node)) count++;
        } else if (node !== scope) {
            count += localizeAttributes(node);
        }
        node = walker.nextNode();
    }
    return count;
}

function syncLocalizeObserver() {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    if (_language === 'en') {
        if (_l10nObserver) { _l10nObserver.disconnect(); _l10nObserver = null; }
        return;
    }
    if (_l10nObserver || !document.body) return;
    _l10nObserver = new MutationObserver((mutations) => {
        if (_language === 'en') return;
        for (const m of mutations) {
            if (m.type !== 'childList') continue;
            m.addedNodes.forEach((node) => {
                if (node.nodeType === 1 || node.nodeType === 3) localizeTree(node);
            });
        }
    });
    _l10nObserver.observe(document.body, { childList: true, subtree: true });
}

/** Paint the toggle with the language the click will switch TO. */
export function updateLanguageToggle() {
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('langToggleBtn');
    if (!btn) return;
    const label = _language === 'en' ? TOGGLE_LABELS.toRussian : TOGGLE_LABELS.toEnglish;
    btn.textContent = label;
    const title = t('lang.toggleTitle');
    btn.title = title;
    btn.setAttribute('aria-label', title);
}

/** Change the language: save the choice, translate static markup and tell script-built panels. */
export function setLanguage(lang) {
    const next = normalizeLanguage(lang);
    _language = next;
    storageSet(next);
    if (typeof document !== 'undefined') {
        document.documentElement.lang = next;
        restoreLocalized();
        applyI18n(document);
        localizeTree(document);
        syncLocalizeObserver();
        updateLanguageToggle();
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        const EventCtor = typeof CustomEvent === 'function' ? CustomEvent : null;
        window.dispatchEvent(EventCtor
            ? new CustomEvent('languageChanged', { detail: { language: next } })
            : { type: 'languageChanged' });
    }
    return next;
}

/** Switch between English and Russian. */
export function toggleLanguage() {
    return setLanguage(_language === 'en' ? 'ru' : 'en');
}

/** Read the saved choice, translate the static markup and wire the sidebar button. Call once at boot. */
export function initI18n() {
    const saved = normalizeLanguage(storageGet() || DEFAULT_LANGUAGE);
    _language = saved;
    if (typeof document !== 'undefined') {
        document.documentElement.lang = saved;
        applyI18n(document);
        localizeTree(document);
        syncLocalizeObserver();
        updateLanguageToggle();
        const btn = document.getElementById('langToggleBtn');
        if (btn && !btn.dataset.i18nWired) {
            btn.dataset.i18nWired = '1';
            btn.addEventListener('click', () => toggleLanguage());
        }
    }
    return saved;
}
