// layerKeys.js — small, pure helpers shared by map layers and the inspector.
// C3: one place for route/grid layer keys and layer-family checks.

export function routeLayerKey(op, rte) {
    return `${op}||${rte}`;
}

export function isDemandLayer(layer) {
    return typeof layer === 'string' && layer.startsWith('demand_');
}

export function isPopulationLayer(layer) {
    return layer === 'pop';
}

export function isPoiLayer(layer) {
    return typeof layer === 'string' && layer.startsWith('poi_');
}

const GRID_LABELS = Object.freeze({
    none: 'None',
    pop: 'GHSL Population',
    poi_total: 'Total POI Attraction',
    poi_total_raw: 'Total POI Raw Count',
    poi_residential: 'Residential Share',
    demand_trip_origin: 'Trip origins (production, trips/km²)',
    demand_trip_destination: 'Trip destinations (attraction, trips/km²)',
    demand_trip_density: 'Trip density (total, origins + destinations, trips/km²)'
});

export function gridLayerLabel(layer) {
    return GRID_LABELS[layer] || (layer ? String(layer) : 'None');
}
