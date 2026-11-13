// drawing.js — v2.3.11.1 (new file — D1)
//
// Manual segment drawing editor. Provides:
//   - startSegmentDraw(key)       — enter drawing mode for a segment
//   - commitSegmentDraw()         — save the drawn path as a segmentOverride
//   - cancelSegmentDraw()         — abandon drawing and clean up
//   - renderDrawingUI()           — refresh the widget + map overlay
//   - undoDrawingVertex()         — called from app.js's dwUndoBtn handler
//
// The drawing loop:
//   1. User enters drawing mode (via review-edit, edit button, or line contextmenu).
//   2. Vertices are drawn on the map (draggable). Clicks on empty map insert a
//      new vertex before the last one (see map.js click handler).
//   3. Save writes { path: [[lat,lon],...] } into state.segmentOverrides[key].
//   4. Cancel discards the in-memory drawing state without touching overrides.

import { state } from './state.js';
import { map } from './leaflet.js';
import { fetchRoadPath } from './api.js';
import { bumpSegmentCacheVersion, recalculateModel } from './math.js';
import { drawAllRoutes } from './map.js';
import { saveState } from './firebase.js';

// ── Overlay layer (markers + polyline) ──
const drawingLayer = L.layerGroup().addTo(map);
let _vertexMarkers = [];
let _previewPolyline = null;
let _vertexSortable = null;

// Generation counter so stale OSRM fetches don't clobber a newer drawing session.
let _drawingGeneration = 0;

const vertexIcon = L.divIcon({
    className: 'drawing-vertex-marker',
    html: '<div style="width:12px;height:12px;background:#0d6efd;border:2px solid #ffffff;border-radius:50%;box-shadow:0 1px 3px rgba(0,0,0,0.4);"></div>',
    iconSize: [16, 16],
    iconAnchor: [8, 8]
});

function getStopLabelsFromKey(key) {
    const parts = (key || '').split('||');
    const s1 = state.stopDatabase[parts[0]];
    const s2 = state.stopDatabase[parts[1]];
    return { fromId: parts[0], toId: parts[1], s1, s2 };
}

function ensureWidgetVisible() {
    const widget = document.getElementById('drawingWidget');
    if (widget) widget.style.display = 'flex';
}

function hideWidget() {
    const widget = document.getElementById('drawingWidget');
    if (widget) widget.style.display = 'none';
}

// ── Map overlay (markers + polyline) ──
function clearOverlay() {
    drawingLayer.clearLayers();
    _vertexMarkers = [];
    _previewPolyline = null;
}

function drawOverlay() {
    clearOverlay();
    if (!state.drawingMode) return;
    const verts = state.drawingVertices;
    if (!Array.isArray(verts) || verts.length < 2) return;

    // Polyline through all vertices
    _previewPolyline = L.polyline(
        verts.map(v => [v.lat, v.lng]),
        { color: '#0d6efd', weight: 4, dashArray: '6, 4', opacity: 0.9 }
    ).addTo(drawingLayer);

    // Vertex markers. First and last are locked to their stops (not draggable);
    // interior vertices are draggable.
    const lastIdx = verts.length - 1;
    verts.forEach((v, idx) => {
        const isEndpoint = (idx === 0 || idx === lastIdx);
        const marker = L.marker([v.lat, v.lng], {
            icon: vertexIcon,
            draggable: !isEndpoint,
            zIndexOffset: 1000
        }).addTo(drawingLayer);
        if (!isEndpoint) {
            marker.on('dragend', (e) => {
                const ll = e.target.getLatLng();
                state.drawingVertices[idx] = { lat: ll.lat, lng: ll.lng };
                if (_previewPolyline) {
                    _previewPolyline.setLatLngs(state.drawingVertices.map(p => [p.lat, p.lng]));
                }
                renderDrawingUI();   // also refreshes lat/lon labels in the list
            });
        }
        _vertexMarkers.push(marker);
    });
}

// ── Vertex list (draggable via Sortable) ──
function renderVertexList() {
    const listEl = document.getElementById('dwVertexList');
    if (!listEl) return;
    const verts = state.drawingVertices;
    const lastIdx = verts.length - 1;
    const { s1, s2 } = getStopLabelsFromKey(state.drawingSegmentKey);

    const items = verts.map((v, idx) => {
        let label;
        if (idx === 0) label = `Start · ${s1?.name || 'from stop'}`;
        else if (idx === lastIdx) label = `End · ${s2?.name || 'to stop'}`;
        else label = `Via ${idx}`;
        const deleteBtn = (idx === 0 || idx === lastIdx)
            ? ''
            : `<span class="delete-link vertex-delete" data-idx="${idx}" style="color:#dc3545; cursor:pointer; font-weight:bold; font-size:11px;" title="Remove vertex">✖</span>`;
        return `<div class="dw-list-item" data-idx="${idx}">
            <span class="drag-handle" style="cursor:grab; color:#adb5bd; padding:0 4px;">⋮⋮</span>
            <span style="flex-grow:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${label} <small style="color:#6c757d;">(${v.lat.toFixed(4)}, ${v.lng.toFixed(4)})</small></span>
            ${deleteBtn}
        </div>`;
    });
    listEl.innerHTML = items.join('');

    // Rebind delete buttons
    listEl.querySelectorAll('.vertex-delete').forEach(el => {
        el.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = parseInt(el.dataset.idx, 10);
            if (isNaN(idx) || idx <= 0 || idx >= state.drawingVertices.length - 1) return;
            state.drawingVertices.splice(idx, 1);
            renderDrawingUI();
        });
    });

    // Init Sortable (drag-to-reorder). Endpoints must stay at ends —
    // Sortable will still allow reordering, so we validate in onEnd.
    if (typeof Sortable !== 'undefined') {
        if (_vertexSortable) _vertexSortable.destroy();
        _vertexSortable = new Sortable(listEl, {
            animation: 150,
            handle: '.drag-handle',
            onEnd: (e) => {
                const { oldIndex, newIndex } = e;
                if (oldIndex === newIndex) return;
                const lastIdx = state.drawingVertices.length - 1;
                // Block moving endpoints
                if (oldIndex === 0 || oldIndex === lastIdx || newIndex === 0 || newIndex === lastIdx) {
                    renderDrawingUI();
                    return;
                }
                const moved = state.drawingVertices.splice(oldIndex, 1)[0];
                state.drawingVertices.splice(newIndex, 0, moved);
                renderDrawingUI();
            }
        });
    }
}

// ── Public: render the whole UI ──
export function renderDrawingUI() {
    if (!state.drawingMode) { hideWidget(); clearOverlay(); return; }
    ensureWidgetVisible();

    const { s1, s2 } = getStopLabelsFromKey(state.drawingSegmentKey);
    const titleEl = document.getElementById('dwTitle');
    if (titleEl) {
        titleEl.innerText = `${s1?.name || state.drawingSegmentKey?.split('||')[0] || '?'} ➡️ ${s2?.name || state.drawingSegmentKey?.split('||')[1] || '?'}`;
    }

    renderVertexList();
    drawOverlay();
}
window.renderDrawingUI = renderDrawingUI;

// ── Public: start drawing a segment ──
window.startSegmentDraw = function(key) {
    if (!key || typeof key !== 'string' || key.split('||').length !== 2) {
        console.error("startSegmentDraw: invalid key", key);
        return;
    }
    if (!window.canEditActiveRoute?.()) {
        alert("Cannot edit this segment (workspace locked or read-only).");
        return;
    }
    const { fromId, toId, s1, s2 } = getStopLabelsFromKey(key);
    if (!s1 || !s2) {
        alert("Cannot find the stops for this segment.");
        return;
    }

    // Cancel any in-progress drawing
    if (state.drawingMode) {
        state.drawingMode = false;
        state.drawingSegmentKey = null;
        state.drawingVertices = [];
    }

    const myGen = ++_drawingGeneration;
    state.drawingMode = true;
    state.drawingSegmentKey = key;

    // Load initial path: user override > OSRM cache > straight line + async fetch
    const override = state.segmentOverrides?.[key]?.path;
    const cached = state.segmentCache?.[key];
    let initialPath = null;
    if (Array.isArray(override) && override.length >= 2) initialPath = override;
    else if (Array.isArray(cached) && cached.length >= 2) initialPath = cached;

    if (initialPath) {
        state.drawingVertices = initialPath.map(([lat, lng]) => ({ lat, lng }));
    } else {
        state.drawingVertices = [
            { lat: parseFloat(s1.lat), lng: parseFloat(s1.lon) },
            { lat: parseFloat(s2.lat), lng: parseFloat(s2.lon) }
        ];
        // Async OSRM fetch — replace the straight line when available
        fetchRoadPath(
            { lat: parseFloat(s1.lat), lon: parseFloat(s1.lon) },
            { lat: parseFloat(s2.lat), lon: parseFloat(s2.lon) }
        ).then(path => {
            if (myGen !== _drawingGeneration) return;      // cancelled/replaced
            if (!state.drawingMode) return;                // exited drawing
            if (!Array.isArray(path) || path.length < 2) return;
            state.drawingVertices = path.map(([lat, lng]) => ({ lat, lng }));
            renderDrawingUI();
        }).catch(() => { /* offline or OSRM down — keep the straight line */ });
    }

    const mapContainer = document.getElementById('map');
    if (mapContainer) mapContainer.style.cursor = 'crosshair';

    renderDrawingUI();
    map.closePopup();
};

// ── Public: save drawing ──
window.commitSegmentDraw = function() {
    if (!state.drawingMode) return;
    const key = state.drawingSegmentKey;
    if (!key) { window.cancelSegmentDraw(); return; }
    if (!state.drawingVertices || state.drawingVertices.length < 2) {
        alert("The drawn path needs at least two points.");
        return;
    }

    const path = state.drawingVertices.map(v => [v.lat, v.lng]);
    state.segmentOverrides[key] = {
        path,
        needsReview: false,
        reviewReason: null
    };
    // Clear the OSRM cache for this segment — the manual path takes over.
    // updateRoutePaths() will re-fetch if the user later resets to OSRM.
    if (state.segmentCache[key]) delete state.segmentCache[key];
    bumpSegmentCacheVersion();

    window.cancelSegmentDraw();
    drawAllRoutes();
    recalculateModel();
    saveState();
};

// ── Public: cancel drawing ──
window.cancelSegmentDraw = function() {
    _drawingGeneration++;   // invalidate any pending OSRM fetches
    state.drawingMode = false;
    state.drawingSegmentKey = null;
    state.drawingVertices = [];
    hideWidget();
    clearOverlay();
    const mapContainer = document.getElementById('map');
    if (mapContainer) mapContainer.style.cursor = '';
    if (_vertexSortable) { _vertexSortable.destroy(); _vertexSortable = null; }
};

// ── Public: undo (called from app.js's dwUndoBtn handler) ──
// The dwUndoBtn handler already splices state.drawingVertices; this
// hook just refreshes the UI.
window.undoDrawingVertex = function() {
    renderDrawingUI();
};