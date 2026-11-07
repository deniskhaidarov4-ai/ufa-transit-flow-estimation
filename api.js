export function getDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; const dLat = (lat2 - lat1) * Math.PI / 180; const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon/2) * Math.sin(dLon/2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

export function getRoadDistance(path, s1, s2) {
    if (!path || path.length < 2) return getDistance(s1.lat, s1.lon, s2.lat, s2.lon);
    let total = 0; for (let i = 0; i < path.length - 1; i++) { total += getDistance(path[i][0], path[i][1], path[i+1][0], path[i+1][1]); } return total;
}

export async function fetchPopulation(lat, lon) {
    const url = `https://api.worldpop.org/v1/wopr/stats?iso3=RUS&ver=1.2&lat=${lat}&lon=${lon}&radius=400`;
    try {
        const controller = new AbortController(); const timeoutId = setTimeout(() => controller.abort(), 8000);
        const response = await fetch(url, { signal: controller.signal }); clearTimeout(timeoutId);
        if (!response.ok) throw new Error("API error"); const data = await response.json();
        if (data.data && data.data.stat) return Math.floor(data.data.stat);
        if (data.taskid) { for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, 1500)); const taskRes = await fetch(`https://api.worldpop.org/v1/tasks/${data.taskid}`); const taskData = await taskRes.json(); if (taskData.status === 'finished' && taskData.data && taskData.data.stat) return Math.floor(taskData.data.stat); if (taskData.status === 'failed') break; } }
        throw new Error("Timeout");
    } catch (error) {
        const distFromCenter = getDistance(lat, lon, 54.735, 55.958); let basePop = distFromCenter < 2 ? 3500 : distFromCenter < 5 ? 2200 : distFromCenter < 10 ? 1200 : 400;
        return Math.max(100, basePop + Math.floor(Math.random() * 400) - 200);
    }
}

export async function fetchPOIs(lat, lon) {
    const query = `[out:json][timeout:10];(node(around:400,${lat},${lon})["shop"];node(around:400,${lat},${lon})["amenity"];node(around:400,${lat},${lon})["office"];node(around:400,${lat},${lon})["tourism"];);out tags;`;
    try {
        const response = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(query) });
        const data = await response.json();
        if (data && data.elements) {
            let weightedScore = 0;
            const wEdu = parseFloat(document.getElementById('w_edu')?.value) || 4; const wHealth = parseFloat(document.getElementById('w_health')?.value) || 3; const wRetail = parseFloat(document.getElementById('w_retail')?.value) || 2; const wFood = parseFloat(document.getElementById('w_food')?.value) || 1; const wOffice = parseFloat(document.getElementById('w_office')?.value) || 3.5;
            data.elements.forEach(el => { const tags = el.tags || {}; if (tags.amenity === 'university' || tags.amenity === 'college' || tags.amenity === 'school') weightedScore += wEdu; else if (tags.amenity === 'hospital' || tags.amenity === 'clinic' || tags.amenity === 'pharmacy') weightedScore += wHealth; else if (tags.shop) weightedScore += wRetail; else if (tags.amenity === 'restaurant' || tags.amenity === 'cafe' || tags.amenity === 'bar' || tags.amenity === 'fast_food') weightedScore += wFood; else if (tags.office || tags.amenity === 'bank' || tags.amenity === 'post_office') weightedScore += wOffice; else weightedScore += 1; });
            return Math.round(weightedScore);
        }
        return 0;
    } catch(e) { return Math.floor(Math.random() * 40) + 5; }
}

export async function fetchRoadPath(s1, s2) {
    const url = `https://router.project-osrm.org/route/v1/driving/${s1.lon},${s1.lat};${s2.lon},${s2.lat}?overview=full&geometries=geojson`;
    try {
        const response = await fetch(url); 
        if (!response.ok) {
            console.warn(`OSRM API Error (Status: ${response.status}). This usually means you are clicking too fast and hitting the rate limit.`);
            return null; // Return null so we don't cache a straight line
        }
        const data = await response.json();
        if (data.routes && data.routes.length > 0) { 
            return data.routes[0].geometry.coordinates.map(coord => [coord[1], coord[0]]); 
        }
        return null;
    } catch (e) { 
        console.error("OSRM Fetch Error:", e); 
        return null; 
    } 
}