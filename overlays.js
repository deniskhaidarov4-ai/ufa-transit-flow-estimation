// overlays.js — v2.3.6: population and baseline grid overlays extracted from map.js.

import { map } from './leaflet.js';
import { state } from './state.js';
import { populationGrid } from './grid.js';
import { baselineGrid } from './baseline.js';

let populationLayer = null;
let populationDataUrl = null;
let baselineLayer = null;
let baselineDataUrl = null;

export function drawPopulationGrid() {
    if (!populationGrid) return;
    if (state.showPopulationGrid || state._previewGridOffset) {
        if (!populationDataUrl) {
            const { meta, data } = populationGrid;
            const canvas = document.createElement('canvas');
            canvas.width = meta.width; canvas.height = meta.height;
            const ctx = canvas.getContext('2d');
            const imgData = ctx.createImageData(meta.width, meta.height);
            for (let i = 0; i < data.length; i++) {
                const val = data[i]; const idx = i * 4;
                if (val > 0) {
                    imgData.data[idx] = 255;
                    imgData.data[idx+1] = Math.max(0, 100 - val);
                    imgData.data[idx+2] = 0;
                    imgData.data[idx+3] = 150;
                }
            }
            ctx.putImageData(imgData, 0, 0);
            populationDataUrl = canvas.toDataURL();
        }
        
        if (populationLayer && map.hasLayer(populationLayer)) map.removeLayer(populationLayer);
        
        const bounds = [[populationGrid.meta.south, populationGrid.meta.west], [populationGrid.meta.north, populationGrid.meta.east]];
        populationLayer = L.imageOverlay(populationDataUrl, bounds, { className: 'population-overlay' });
        
        const offX = state._previewGridOffset ? state._previewGridOffset.x : (state.populationGridOffset?.x || 0);
        const offY = state._previewGridOffset ? state._previewGridOffset.y : (state.populationGridOffset?.y || 0);
        populationLayer.setBounds([
            [populationGrid.meta.south + offY, populationGrid.meta.west + offX],
            [populationGrid.meta.north + offY, populationGrid.meta.east + offX]
        ]);
        if (!map.hasLayer(populationLayer)) populationLayer.addTo(map);
    } else {
        if (populationLayer && map.hasLayer(populationLayer)) map.removeLayer(populationLayer);
    }
}

export function drawBaselineGrid() {
    if (!baselineGrid) return;
    if (state.showBaselineGrid || state._previewBaselineOffset) {
        if (!baselineDataUrl) {
            const { meta, data } = baselineGrid;
            const canvas = document.createElement('canvas');
            canvas.width = meta.width; canvas.height = meta.height;
            const ctx = canvas.getContext('2d');
            const imgData = ctx.createImageData(meta.width, meta.height);

            for (let r = 0; r < meta.height; r++) {
                const actualRow = meta.height - 1 - r;
                for (let c = 0; c < meta.width; c++) {
                    const idx = (r * meta.width + c) * 9;
                    const pois = data[idx] + data[idx+1] + data[idx+2] + data[idx+3] + data[idx+4] + data[idx+5] + data[idx+6] + data[idx+7];
                    
                    if (pois > 0) {
                        const pxIdx = (actualRow * meta.width + c) * 4;
                        imgData.data[pxIdx] = 128;
                        imgData.data[pxIdx+1] = 0;
                        imgData.data[pxIdx+2] = 128;
                        imgData.data[pxIdx+3] = Math.min(255, 60 + (pois * 15));
                    }
                }
            }
            ctx.putImageData(imgData, 0, 0);
            baselineDataUrl = canvas.toDataURL();
        }

        if (baselineLayer && map.hasLayer(baselineLayer)) map.removeLayer(baselineLayer);
        
        const offX = state._previewBaselineOffset ? state._previewBaselineOffset.x : (state.baselineGridOffset?.x || 0);
        const offY = state._previewBaselineOffset ? state._previewBaselineOffset.y : (state.baselineGridOffset?.y || 0);

        const bounds = [
            [baselineGrid.meta.south + offY, baselineGrid.meta.west + offX], 
            [baselineGrid.meta.north + offY, baselineGrid.meta.east + offX]
        ];
        baselineLayer = L.imageOverlay(baselineDataUrl, bounds, { className: 'population-overlay' });
        if (!map.hasLayer(baselineLayer)) baselineLayer.addTo(map);
    } else {
        if (baselineLayer && map.hasLayer(baselineLayer)) map.removeLayer(baselineLayer);
    }
}