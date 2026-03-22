/**
 * nuPlan Dataset Visualizer
 * Canvas 기반 시각화 — nuPlan 네이티브 프레임 기반 렌더링
 */

// ===== 색상 팔레트 =====
const COLORS = {
    ego: '#00FF00',
    vehicle: '#00FFFF',      // Bright Cyan
    pedestrian: '#FFA500',   // Bright Orange
    bicycle: '#FF00FF',      // Bright Magenta
    traffic_cone: '#FF4500', // Orange Red
    barrier: '#FFFF00',      // Yellow
    czone_sign: '#E0E0E0',   // Light Gray
    generic_object: '#FFFFFF', // White
    // 맵 레이어
    baseline_paths: '#6B7B8D',
    lane_connectors: '#5AC8FA',
    crosswalks: '#FFCC00',
    stop_polygons: '#FF3B30',
    intersections: '#34C759',
    road_segments: '#484f58',
    boundaries: '#92a8d1',
    carpark_areas: '#f7cac9',
    generic_drivable_areas: '#034f84',
    lanes_polygons: '#b1cbbb',
    lane_group_connectors: '#eea29a',
    lane_groups_polygons: '#c94c4c',
    walkways: '#80ced6',
    // 신호등
    traffic_light: {
        green: '#34C759',
        red: '#FF3B30',
        unknown: '#8E8E93',
    },
    ego_trajectory: '#00d9ff',
    goal: '#FF00FF',
};

// ===== 전역 상태 =====
let sceneData = null;          // 1단계 scene 데이터
let allFrames = [];            // 모든 프레임 데이터
let objectTrajectories = {};   // 객체 궤적 캐시
let currentStep = 0;
let maxStep = 0;
let isPlaying = false;
let playbackInterval = null;
let playbackSpeed = 1;
let playbackMode = 'loop';

// 뷰포트
let viewState = {
    offsetX: 0, offsetY: 0,
    scale: 3, isDragging: false,
    lastMouseX: 0, lastMouseY: 0,
};

// 레이어 가시성
let layerVisibility = {
    ego: true, vehicle: true, pedestrian: true, bicycle: true,
    traffic_cone: true, barrier: true, generic_object: true,
    baseline_paths: true, lane_connectors: true, crosswalks: true,
    stop_polygons: true, intersections: true, road_segments: true,
    boundaries: true, carpark_areas: true, generic_drivable_areas: true,
    lanes_polygons: true, lane_group_connectors: true, lane_groups_polygons: true,
    walkways: true, traffic_lights: true, ego_trajectory: true, objects_trajectory: true,
};

// DOM 요소
let canvas, ctx;
let selectedObject = null;
let hoveredObject = null;

// 커스텀 드롭다운 관련
let dbSelectorCustom, dbSelectedDisplay, dbDropdownPanel, dbSearchInput, dbFileList;
let allDbFiles = []; // 검색을 위한 전체 파일 캐시
let currentZipName = '';
let currentDbOffset = 0;
let dbSearchTimeout = null;

// Leaflet 맵
let leafletMap = null;
let tileLayer = null;
let currentBgMapStyle = 'none';

// ===== 초기화 =====
document.addEventListener('DOMContentLoaded', () => {
    initializeDOM();
    initializeCanvas();
    initializeLeafletMap();
    initializeEventListeners();
    loadDatasetList();
});

function initializeDOM() {
    canvas = document.getElementById('main-canvas');
    ctx = canvas.getContext('2d');

    // 커스텀 드롭다운 요소
    dbSelectorCustom = document.getElementById('db-selector-custom');
    dbSelectedDisplay = document.getElementById('db-selected-display');
    dbDropdownPanel = document.getElementById('db-dropdown-panel');
    dbSearchInput = document.getElementById('db-search-input');
    dbFileList = document.getElementById('db-file-list');
}

function initializeCanvas() {
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
}

function initializeLeafletMap() {
    console.log("Initializing Leaflet Map...");
    if (typeof L === 'undefined') {
        console.error("Leaflet (L) is not defined! Check CDN connection.");
        return;
    }
    leafletMap = L.map('map-container', {
        zoomControl: false,
        attributionControl: false,
        dragging: false,
        scrollWheelZoom: false,
        doubleClickZoom: false,
        boxZoom: false,
        keyboard: false,
        zoomSnap: 0.001, // Even more precise snap
        zoomDelta: 0,
        fadeAnimation: false // Reduce jitter
    }).setView([37.5665, 126.9780], 13); // Default to Seoul or 0,0
    
    // 기본 타일은 비워둠 (No Map)
    updateLeafletMapStyle();
}

function updateLeafletMapStyle() {
    if (tileLayer) {
        leafletMap.removeLayer(tileLayer);
        tileLayer = null;
    }
    
    if (currentBgMapStyle === 'osm') {
        tileLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 22, maxNativeZoom: 19 });
    } else if (currentBgMapStyle === 'google-sat') {
        tileLayer = L.tileLayer('https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { maxZoom: 22, maxNativeZoom: 20 });
    } else if (currentBgMapStyle === 'google-hybrid') {
        tileLayer = L.tileLayer('https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', { maxZoom: 22, maxNativeZoom: 20 });
    }
    
    if (tileLayer) {
        tileLayer.addTo(leafletMap);
    }
}

function syncLeafletMap() {
    if (!leafletMap || !sceneData || !sceneData.origin || !sceneData.origin.lat || !sceneData.origin.lon) {
        return;
    }

    try {
        const originLat = sceneData.origin.lat;
        const originLon = sceneData.origin.lon;
        
        const pi = Math.PI;
        const rad = originLat * pi / 180;
        
        // 1. Precise Zoom Calculation (Web Mercator)
        // Web Mercator Pixels-per-meter at Latitude:
        // ppm = 256 * 2^zoom / (C * cos(lat))
        // zoom = log2(ppm * C * cos(lat) / 256)
        const C = 40075016.686; // Earth Circumference (m)
        const zoom = Math.log2(viewState.scale * C * Math.cos(rad) / 256);
        
        // 2. Center Calculation (Relative to Origin)
        // Camera Center displacement in World Meters relative to Origin(0,0 in local)
        const raw_dx = -viewState.offsetX / viewState.scale;
        const raw_dy = viewState.offsetY / viewState.scale; // North(+)

        // 2.1 Apply Grid Convergence Rotation
        // The UTM Grid North is tilted by meridian_convergence relative to True North.
        // We rotate the vector clockwise by the convergence angle.
        const conv_deg = sceneData.origin.meridian_convergence || 0;
        const conv_rad = conv_deg * pi / 180;
        
        // Rotation matrix for clockwise rotation:
        // x' = x*cos(theta) + y*sin(theta)
        // y' = -x*sin(theta) + y*cos(theta)
        const dx = raw_dx * Math.cos(conv_rad) + raw_dy * Math.sin(conv_rad);
        const dy = -raw_dx * Math.sin(conv_rad) + raw_dy * Math.cos(conv_rad);

        // Displacement to Degrees (Spherical Approx focused on delta)
        const R = 6378137.0; // WGS84 Major Axis
        const latOffset = (dy / R) * (180 / pi);
        const lonOffset = (dx / R) * (180 / pi) / Math.cos(rad);

        // 3. Fine-tuning Offset (User adjustable via code if needed)
        // If Southeast offset persists, adjust these decimals
        const FIX_LAT_OFFSET = 0.0000;
        const FIX_LON_OFFSET = 0.0000;

        const centerLat = originLat + latOffset + FIX_LAT_OFFSET;
        const centerLon = originLon + lonOffset + FIX_LON_OFFSET;

        leafletMap.setView([centerLat, centerLon], zoom, { animate: false });
    } catch (err) {
        console.error("Error syncing Leaflet map:", err);
    }
}

function resizeCanvas() {
    const rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = rect.width;
    canvas.height = rect.height;
    
    if (leafletMap) leafletMap.invalidateSize();
    render();
}

function initializeEventListeners() {
    // 데이터셋/파일/scene 선택
    document.getElementById('dataset-select').addEventListener('change', onDatasetChange);
    
    // 커스텀 드롭다운 이벤트
    dbSelectedDisplay.addEventListener('click', (e) => {
        e.stopPropagation();
        dbDropdownPanel.classList.toggle('hidden');
        if (!dbDropdownPanel.classList.contains('hidden')) {
            dbSearchInput.focus();
        }
    });

    document.addEventListener('click', (e) => {
        if (!dbSelectorCustom.contains(e.target)) {
            dbDropdownPanel.classList.add('hidden');
        }
    });

    dbSearchInput.addEventListener('input', (e) => {
        const query = e.target.value.toLowerCase();
        filterDbFiles(query);
    });

    document.getElementById('btn-load').addEventListener('click', onLoadClick);
    document.getElementById('scene-select').addEventListener('change', onSceneChange);

    // 타임라인
    document.getElementById('timeline-slider').addEventListener('input', e => setStep(parseInt(e.target.value)));
    document.getElementById('btn-first').addEventListener('click', () => {
        if (currentStep === 0) playPreviousScene();
        else setStep(0);
    });
    document.getElementById('btn-prev').addEventListener('click', () => setStep(currentStep - 1));
    document.getElementById('btn-play').addEventListener('click', togglePlayback);
    document.getElementById('btn-next').addEventListener('click', () => setStep(currentStep + 1));
    document.getElementById('btn-last').addEventListener('click', () => {
        if (currentStep === maxStep) playNextScene();
        else setStep(maxStep);
    });

    document.getElementById('playback-speed').addEventListener('change', e => {
        playbackSpeed = parseFloat(e.target.value);
        if (isPlaying) { stopPlayback(); startPlayback(); }
    });
    document.getElementById('playback-mode').addEventListener('change', e => {
        playbackMode = e.target.value;
    });

    // 레이어 체크박스
    document.querySelectorAll('.layer-checkbox input').forEach(cb => {
        cb.addEventListener('change', e => {
            layerVisibility[e.target.dataset.layer] = e.target.checked;
            render();
        });
    });

    // 배경 지도 라디오
    document.querySelectorAll('input[name="bg-map"]').forEach(radio => {
        radio.addEventListener('change', e => {
            currentBgMapStyle = e.target.value;
            updateLeafletMapStyle();
        });
    });

    // 캔버스 마우스
    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('mouseup', () => { viewState.isDragging = false; });
    canvas.addEventListener('mouseleave', () => { viewState.isDragging = false; });
    canvas.addEventListener('wheel', onMouseWheel);
    canvas.addEventListener('click', onCanvasClick);

    // 팝업
    document.getElementById('popup-close').addEventListener('click', () => {
        document.getElementById('object-info-popup').classList.add('hidden');
        selectedObject = null;
        render();
    });
}

// ===== API 호출 =====
async function loadDatasetList() {
    try {
        const resp = await fetch('/api/datasets');
        const result = await resp.json();
        if (result.success) {
            const sel = document.getElementById('dataset-select');
            sel.innerHTML = '<option value="">데이터셋 선택...</option>';
            result.datasets.forEach(ds => {
                const opt = document.createElement('option');
                opt.value = ds.name;
                opt.textContent = `${ds.name} (${ds.size_gb} GB)`;
                sel.appendChild(opt);
            });
        }
    } catch (e) { console.error('Dataset list error:', e); }
}

async function onDatasetChange(e) {
    currentZipName = e.target.value;
    allDbFiles = [];
    currentDbOffset = 0;
    
    // UI 초기화
    dbSelectedDisplay.textContent = '파일 선택...';
    dbSelectedDisplay.dataset.value = '';
    dbFileList.innerHTML = '';
    
    document.getElementById('btn-load').disabled = true;
    document.getElementById('scene-select').innerHTML = '<option value="">Scene 선택...</option>';
    document.getElementById('scene-select').disabled = true;
    
    sceneData = null;
    allFrames = [];
    render();

    if (currentZipName) {
        fetchDbFiles();
    }
}

async function fetchDbFiles() {
    showLoading(true, 'DB 파일 목록 로딩 중...');

    // 기존 "더 보기" 항목 제거
    const existingMore = dbFileList.querySelector('.load-more');
    if (existingMore) existingMore.remove();

    try {
        const resp = await fetch(`/api/dataset/${currentZipName}/files?offset=${currentDbOffset}`);
        const result = await resp.json();
        if (result.success) {
            const startIndex = currentDbOffset;
            result.files.forEach((f, i) => {
                const fileObj = {
                    index: startIndex + i + 1,
                    name: f.name,
                    size: f.size_mb,
                    value: JSON.stringify({ zip_name: currentZipName, internal_path: f.internal_path })
                };
                allDbFiles.push(fileObj);
                appendDbOption(fileObj);
            });

            currentDbOffset += result.files.length;
            if (result.has_more) {
                const moreBtn = document.createElement('div');
                moreBtn.className = 'dropdown-item load-more';
                moreBtn.textContent = `📁 더 보기 (+${result.total_count - currentDbOffset} more files)`;
                moreBtn.addEventListener('click', (e) => {
                    e.stopPropagation(); // 드롭다운이 닫히지 않도록 방지
                    fetchDbFiles();
                });
                dbFileList.appendChild(moreBtn);
            }
        }
    } catch (e) { console.error('fetchDbFiles error:', e); }
    showLoading(false);
}

function appendDbOption(file) {
    const item = document.createElement('div');
    item.className = 'dropdown-item';
    item.textContent = `${file.index}. ${file.name} (${file.size} MB)`;
    item.dataset.value = file.value;
    item.addEventListener('click', () => {
        dbSelectedDisplay.textContent = item.textContent;
        dbSelectedDisplay.dataset.value = file.value;
        dbDropdownPanel.classList.add('hidden');
        document.getElementById('btn-load').disabled = false;
    });
    dbFileList.appendChild(item);
}

function filterDbFiles(query) {
    dbFileList.innerHTML = '';
    const filtered = allDbFiles.filter(f => f.name.toLowerCase().includes(query));
    
    if (filtered.length === 0) {
        const noResults = document.createElement('div');
        noResults.className = 'dropdown-item no-results';
        noResults.textContent = '검색 결과 없음';
        dbFileList.appendChild(noResults);
    } else {
        filtered.forEach(f => appendDbOption(f));
    }

    // 검색 중에는 "더 보기" 버튼을 숨김 (오프셋 꼬임 방지)
    // 검색어가 없을 때만 마지막에 "더 보기" 버튼 복구 가능하지만, 
    // 여기서는 단순화를 위해 검색 시에는 전체 로드된 리스트 내에서만 보여줌
}

async function onLoadClick() {
    const val = dbSelectedDisplay.dataset.value;
    if (val) {
        const dbInfo = JSON.parse(val);
        loadSceneData(dbInfo.zip_name, dbInfo.internal_path);
    }
}

async function loadSceneData(zip_name, internal_path) {
    showLoading(true, 'DB 파일 추출 및 로딩 중...');
    try {
        const resp = await fetch('/api/load', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ zip_name, internal_path }),
        });
        const result = await resp.json();
        if (result.success) {
            const sceneSel = document.getElementById('scene-select');
            sceneSel.innerHTML = '';
            result.scenes.forEach((sc, i) => {
                const opt = document.createElement('option');
                opt.value = sc.token;
                const tags = sc.scenario_tags.length > 0 ? ` [${sc.scenario_tags.join(', ')}]` : '';
                opt.textContent = `${i + 1}. ${sc.name} (${sc.frame_count} frames)${tags}`;
                sceneSel.appendChild(opt);
            });
            sceneSel.disabled = false;
            document.getElementById('scene-info').textContent = `${result.scenes.length} scenes`;

            // 첫 scene 자동 로드
            if (result.scenes.length > 0) {
                sceneSel.value = result.scenes[0].token;
                await loadScene(result.scenes[0].token);
            }
        } else {
            alert('로드 실패: ' + result.error);
        }
    } catch (e) { console.error(e); alert('로드 오류: ' + e); }
    showLoading(false);
}

async function onSceneChange(e) {
    if (e.target.value) {
        await loadScene(e.target.value);
    }
}

async function loadScene(sceneToken) {
    showLoading(true, 'Scene 데이터 로딩 중...');
    try {
        // 1단계: scene 메타 + ego궤적 + 맵
        const resp1 = await fetch(`/api/scene/${sceneToken}`);
        const result1 = await resp1.json();
        if (!result1.success) {
            console.error('Scene load failed:', result1.error);
            showLoading(false);
            return;
        }
        sceneData = result1.data;
        maxStep = sceneData.timeline.frame_count - 1;
        document.getElementById('timeline-slider').max = maxStep;

        // 시나리오 태그 표시
        const tagsDiv = document.getElementById('scenario-tags');
        tagsDiv.innerHTML = '';
        if (sceneData.scene.scenario_tags.length > 0) {
            sceneData.scene.scenario_tags.forEach(tag => {
                const badge = document.createElement('span');
                badge.className = 'tag-badge';
                badge.textContent = tag;
                tagsDiv.appendChild(badge);
            });
        } else {
            tagsDiv.innerHTML = '<span style="color:#8b949e;font-size:11px;">No tags</span>';
        }

        // 2단계: 모든 프레임 데이터
        showLoading(true, '프레임 데이터 로딩 중...');
        const resp2 = await fetch(`/api/all-frames/${sceneToken}`);
        const result2 = await resp2.json();
        if (result2.success) {
            allFrames = result2.frames;
        } else {
            allFrames = [];
        }

        objectTrajectories = {};
        for (let fIdx = 0; fIdx < allFrames.length; fIdx++) {
            const frame = allFrames[fIdx];
            if (!frame.boxes) continue;
            for (const box of frame.boxes) {
                const token = box.track_token;
                if (!token || token === 'ego') continue;
                if (!objectTrajectories[token]) objectTrajectories[token] = [];
                objectTrajectories[token].push({ x: box.x, y: box.y, step: fIdx });
            }
        }

        resetViewport();
        setStep(0);
        updateTimelineTags();

        const boxCount = allFrames.length > 0 ? allFrames[0].boxes.length : 0;
        document.getElementById('scene-info').textContent =
            `${sceneData.timeline.frame_count} frames, ${boxCount} objects`;

        // Sync initial Leaflet bounds if origin available
        if (sceneData.origin && sceneData.origin.lat) {
            syncLeafletMap();
        }

    } catch (e) {
        console.error(e);
        alert('Scene 로드 중 오류가 발생했습니다.');
    }
    showLoading(false);
}

// ===== 타임라인 =====
function setStep(step) {
    if (!sceneData) return;
    currentStep = Math.max(0, Math.min(step, maxStep));
    document.getElementById('timeline-slider').value = currentStep;
    updateTimeDisplay();
    updateCurrentTagDisplay();
    render();
}

function updateTimeDisplay() {
    if (!sceneData) return;
    const t = sceneData.timeline.frames[currentStep];
    document.getElementById('step-display').textContent = `Frame: ${currentStep} / ${maxStep}`;
    document.getElementById('time-display').textContent = `Time: ${t ? t.timestamp_s.toFixed(2) : 0}s`;
}

function updateCurrentTagDisplay() {
    if (!sceneData) return;
    const tags = sceneData.timeline.frames[currentStep]?.tags || [];
    const tagElem = document.getElementById('current-scenario-tag');
    if (tags.length > 0) {
        tagElem.textContent = `Tag: ${tags.join(', ')}`;
    } else {
        tagElem.textContent = `Tag: None`;
    }
}

function updateTimelineTags() {
    const container = document.getElementById('timeline-tags');
    container.innerHTML = '';
    if (!sceneData || !sceneData.timeline || maxStep <= 0) return;

    for (let i = 0; i <= maxStep; i++) {
        const frame = sceneData.timeline.frames[i];
        if (frame && frame.tags && frame.tags.length > 0) {
            const pct = (i / maxStep) * 100;
            const marker = document.createElement('div');
            marker.className = 'tag-marker';
            marker.style.left = `${pct}%`;
            marker.setAttribute('data-tag', frame.tags.join(', '));
            // jump to frame on click
            marker.addEventListener('click', (e) => {
                e.stopPropagation();
                setStep(i);
            });
            container.appendChild(marker);
        }
    }
}

function togglePlayback() {
    isPlaying ? stopPlayback() : startPlayback();
}

function startPlayback() {
    isPlaying = true;
    document.getElementById('btn-play').textContent = '⏸';
    const intervalMs = 50 / playbackSpeed;  // 20Hz base
    playbackInterval = setInterval(() => {
        if (currentStep >= maxStep) {
            if (playbackMode === 'loop') {
                setStep(0);
            } else if (playbackMode === 'continuous') {
                stopPlayback();
                setTimeout(playNextScene, 10);
            } else {
                stopPlayback();
            }
        } else {
            setStep(currentStep + 1);
        }
    }, intervalMs);
}

async function playNextScene() {
    const sceneSel = document.getElementById('scene-select');
    if (!sceneSel) return;
    const currentIdx = sceneSel.selectedIndex;
    if (currentIdx < sceneSel.options.length - 1 && sceneSel.options[currentIdx + 1].value) {
        sceneSel.selectedIndex = currentIdx + 1;
        await loadScene(sceneSel.value);
        if (playbackMode === 'continuous') {
            startPlayback();
        }
    } else {
        stopPlayback();
    }
}

async function playPreviousScene() {
    const sceneSel = document.getElementById('scene-select');
    if (!sceneSel) return;
    const currentIdx = sceneSel.selectedIndex;
    if (currentIdx > 0 && sceneSel.options[currentIdx - 1].value) {
        sceneSel.selectedIndex = currentIdx - 1;
        await loadScene(sceneSel.value);
    } else {
        stopPlayback();
    }
}

function stopPlayback() {
    isPlaying = false;
    document.getElementById('btn-play').textContent = '▶';
    if (playbackInterval) { clearInterval(playbackInterval); playbackInterval = null; }
}

// ===== 마우스 이벤트 =====
function onMouseDown(e) {
    viewState.isDragging = true;
    viewState.lastMouseX = e.clientX;
    viewState.lastMouseY = e.clientY;
}

function onMouseMove(e) {
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    const worldX = (cx - centerX - viewState.offsetX) / viewState.scale;
    const worldY = -(cy - centerY - viewState.offsetY) / viewState.scale;

    document.getElementById('mouse-position').textContent = `X: ${worldX.toFixed(1)}, Y: ${worldY.toFixed(1)}`;

    if (viewState.isDragging) {
        viewState.offsetX += e.clientX - viewState.lastMouseX;
        viewState.offsetY += e.clientY - viewState.lastMouseY;
        viewState.lastMouseX = e.clientX;
        viewState.lastMouseY = e.clientY;
        syncLeafletMap();
        render();
    } else if (sceneData && allFrames.length > 0) {
        const newHover = findObjectAtPosition(worldX, worldY);
        let hoverChanged = false;
        
        if (!newHover && hoveredObject) hoverChanged = true;
        else if (newHover && !hoveredObject) hoverChanged = true;
        else if (newHover && hoveredObject) {
            if (newHover.category === 'MapFeature' && hoveredObject.category === 'MapFeature') {
                hoverChanged = (newHover.type !== hoveredObject.type || newHover.feature.id !== hoveredObject.feature.id);
            } else if (newHover.track_token && hoveredObject.track_token) {
                hoverChanged = (newHover.track_token !== hoveredObject.track_token);
            } else {
                hoverChanged = true;
            }
        }
        
        if (hoverChanged) {
            hoveredObject = newHover;
            canvas.style.cursor = hoveredObject ? 'pointer' : 'grab';
            render();
        }
    }
}

function onMouseWheel(e) {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    const worldX = (mx - centerX - viewState.offsetX) / viewState.scale;
    const worldY = -(my - centerY - viewState.offsetY) / viewState.scale;

    const factor = e.deltaY > 0 ? 0.9 : 1.1;
    viewState.scale = Math.max(0.1, Math.min(viewState.scale * factor, 50));

    viewState.offsetX = mx - centerX - worldX * viewState.scale;
    viewState.offsetY = my - centerY + worldY * viewState.scale;

    document.getElementById('zoom-level').textContent = `Zoom: ${Math.round(viewState.scale * 100)}%`;
    updateScaleBar();
    syncLeafletMap();
    render();
}

function onCanvasClick(e) {
    if (viewState.isDragging) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    const worldX = (cx - centerX - viewState.offsetX) / viewState.scale;
    const worldY = -(cy - centerY - viewState.offsetY) / viewState.scale;

    const obj = findObjectAtPosition(worldX, worldY);
    if (obj) {
        selectedObject = obj;
        showObjectInfo(obj);
    } else {
        selectedObject = null;
        document.getElementById('object-info-popup').classList.add('hidden');
    }
    render();
}

function findObjectAtPosition(wx, wy) {
    if (!allFrames[currentStep]) return null;
    const threshold = 3 / viewState.scale;

    // 1. Check Dynamic Objects first (higher z-order priority)
    const boxes = allFrames[currentStep].boxes;
    for (const box of boxes) {
        const dx = wx - box.x;
        const dy = wy - box.y;
        const halfL = (box.length || 4) / 2 + threshold;
        const halfW = (box.width || 2) / 2 + threshold;
        if (Math.abs(dx) < halfL && Math.abs(dy) < halfW) {
            return box;
        }
    }

    // 2. Check Ego
    if (sceneData && sceneData.ego_trajectory[currentStep]) {
        const ego = sceneData.ego_trajectory[currentStep];
        if (Math.abs(wx - ego.x) < 3 && Math.abs(wy - ego.y) < 1.5) {
            return { ...ego, category: 'ego', track_token: 'ego' };
        }
    }

    // 2.5 Check Traffic Lights (Dynamic)
    // Traffic Light status is tied to lane_connectors. We check hit on the light bulb or the lane itself.
    if (layerVisibility.traffic_lights && sceneData && sceneData.map_features && sceneData.map_features.lane_connectors) {
        const tlList = allFrames[currentStep].traffic_lights;
        if (tlList) {
            const statusMap = {};
            for (const tl of tlList) statusMap[tl.lane_connector_id] = tl.status;
            
            const mapThreshold = 1.5 / viewState.scale;
            for (const lc of sceneData.map_features.lane_connectors) {
                const status = statusMap[lc.id];
                if (status && lc.polyline && lc.polyline.length > 0) {
                    const pt = lc.polyline[0];
                    // 신호등 원 반경(1.5m -> 2.0m 마진) 이내이거나, 해당 통제 차선을 클릭한 경우
                    if (Math.hypot(wx - pt[0], wy - pt[1]) < 2.0 || isPointNearPolyline(wx, wy, lc.polyline, mapThreshold)) {
                        return { 
                            category: 'TrafficLight', 
                            id: lc.id, 
                            status: status, 
                            color: COLORS.traffic_light[status] || COLORS.traffic_light.unknown,
                            feature: lc 
                        };
                    }
                }
            }
        }
    }

    // 3. Check Map Features
    if (!sceneData || !sceneData.map_features) return null;
    const mapThreshold = 1.5 / viewState.scale;
    const polys = [
        ['road_segments', '도로 구간', COLORS.road_segments],
        ['generic_drivable_areas', '일반 주행 가능 구역', COLORS.generic_drivable_areas],
        ['carpark_areas', '주차장 구역', COLORS.carpark_areas],
        ['intersections', '교차로', COLORS.intersections],
        ['crosswalks', '횡단보도', COLORS.crosswalks],
        ['walkways', '인도 (Walkways)', COLORS.walkways],
        ['lanes_polygons', '차선 (Polygons)', COLORS.lanes_polygons],
        ['lane_groups_polygons', '차선 그룹', COLORS.lane_groups_polygons],
        ['stop_polygons', '정지선 구역', COLORS.stop_polygons],
    ];

    for (const [key, koName, color] of polys) {
        if (layerVisibility[key] && sceneData.map_features[key]) {
            for (const feature of sceneData.map_features[key]) {
                if (feature.polygon && isPointInPolygon(wx, wy, feature.polygon)) {
                    return { category: 'MapFeature', type: key, typeKo: koName, color: color, feature: feature };
                }
            }
        }
    }

    const lines = [
        ['baseline_paths', '경로 기준선', COLORS.baseline_paths],
        ['lane_connectors', '차선 연결선', COLORS.lane_connectors],
        ['boundaries', '경계선', COLORS.boundaries],
        ['lane_group_connectors', '차선 그룹 연결선', COLORS.lane_group_connectors],
    ];

    for (const [key, koName, color] of lines) {
        if (layerVisibility[key] && sceneData.map_features[key]) {
            for (const feature of sceneData.map_features[key]) {
                if (feature.polyline && isPointNearPolyline(wx, wy, feature.polyline, mapThreshold)) {
                    return { category: 'MapFeature', type: key, typeKo: koName, color: color, feature: feature };
                }
            }
        }
    }

    return null;
}

function showObjectInfo(obj) {
    const popup = document.getElementById('object-info-popup');
    const title = document.getElementById('popup-title');
    const content = document.getElementById('popup-content');

    if (obj.category === 'MapFeature') {
        title.innerHTML = `<span style="color: ${obj.color}">●</span> ${obj.typeKo}`;
        let html = '';
        html += `<div class="prop-row"><span class="prop-label">Map Layer</span><span class="prop-value">${obj.type}</span></div>`;
        if (obj.feature.id !== undefined) {
             html += `<div class="prop-row"><span class="prop-label">ID</span><span class="prop-value">${obj.feature.id}</span></div>`;
        }
        if (obj.feature.polygon) {
             html += `<div class="prop-row"><span class="prop-label">Polygon Points</span><span class="prop-value">${obj.feature.polygon.length}</span></div>`;
        }
        if (obj.feature.polyline) {
             html += `<div class="prop-row"><span class="prop-label">Polyline Points</span><span class="prop-value">${obj.feature.polyline.length}</span></div>`;
        }

        content.innerHTML = html;
        popup.classList.remove('hidden');
        return;
    }

    if (obj.category === 'TrafficLight') {
        title.innerHTML = `<span style="color: ${obj.color}">●</span> Traffic Light`;
        let html = '';
        html += `<div class="prop-row"><span class="prop-label">Status</span><span style="color:${obj.color};font-weight:bold;text-transform:uppercase;" class="prop-value">${obj.status}</span></div>`;
        html += `<div class="prop-row"><span class="prop-label">Lane Connector ID</span><span class="prop-value">${obj.id}</span></div>`;
        if (obj.feature && obj.feature.polyline) {
            html += `<div class="prop-row"><span class="prop-label">Controlled Lane Pts</span><span class="prop-value">${obj.feature.polyline.length}</span></div>`;
        }
        content.innerHTML = html;
        popup.classList.remove('hidden');
        return;
    }

    title.textContent = obj.category === 'ego' ? '🚗 Ego Vehicle' : `📦 ${obj.category}`;

    let html = '';
    const props = [
        ['Track', obj.track_token ? obj.track_token : '-'],
        ['Category', obj.category],
        ['Position', `(${(obj.x || 0).toFixed(2)}, ${(obj.y || 0).toFixed(2)})`],
        ['Size', obj.length ? `${obj.length.toFixed(1)} × ${obj.width.toFixed(1)} × ${(obj.height || 0).toFixed(1)}` : '-'],
        ['Yaw', obj.yaw != null ? `${(obj.yaw * 180 / Math.PI).toFixed(1)}°` : obj.heading != null ? `${(obj.heading * 180 / Math.PI).toFixed(1)}°` : '-'],
        ['Speed', obj.speed != null ? `${obj.speed.toFixed(1)} m/s` : obj.vx != null ? `${Math.sqrt(obj.vx ** 2 + (obj.vy || 0) ** 2).toFixed(1)} m/s` : '-'],
        ['Confidence', obj.confidence != null ? `${(obj.confidence * 100).toFixed(0)}%` : '-'],
    ];
    props.forEach(([label, value]) => {
        html += `<div class="prop-row"><span class="prop-label">${label}</span><span class="prop-value">${value}</span></div>`;
    });

    content.innerHTML = html;
    popup.classList.remove('hidden');
}

// ===== 뷰포트 =====
function resetViewport() {
    if (!sceneData || !sceneData.ego_trajectory || sceneData.ego_trajectory.length === 0) return;
    const ego = sceneData.ego_trajectory[0];
    viewState.scale = 3;
    viewState.offsetX = -ego.x * viewState.scale;
    viewState.offsetY = ego.y * viewState.scale;
    document.getElementById('zoom-level').textContent = `Zoom: ${Math.round(viewState.scale * 100)}%`;
    updateScaleBar();
}

function updateScaleBar() {
    const pxFor = 50;
    const metersFor = pxFor / viewState.scale;
    const nice = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
    let val = nice[0];
    for (const v of nice) {
        if (v <= metersFor * 1.5) val = v;
        else break;
    }
    document.querySelector('.scale-bar-line').style.width = `${val * viewState.scale}px`;
    document.getElementById('scale-value').textContent = val >= 1000 ? `${val / 1000} km` : `${val} m`;
}

// ===== 렌더링 =====
function render() {
    if (!ctx) return;

    if (currentBgMapStyle === 'none') {
        ctx.fillStyle = '#0d1117';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
    } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    if (!sceneData) {
        ctx.fillStyle = '#8892b0';
        ctx.font = '18px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Dataset과 DB File을 선택한 후 Load 버튼을 클릭하세요', canvas.width / 2, canvas.height / 2);
        return;
    }

    ctx.save();
    ctx.translate(canvas.width / 2 + viewState.offsetX, canvas.height / 2 + viewState.offsetY);
    ctx.scale(viewState.scale, -viewState.scale);

    // 맵 레이어
    if (layerVisibility.road_segments) drawPolygons(sceneData.map_features.road_segments, COLORS.road_segments, 0.3);
    if (layerVisibility.generic_drivable_areas) drawPolygons(sceneData.map_features.generic_drivable_areas, COLORS.generic_drivable_areas, 0.3);
    if (layerVisibility.carpark_areas) drawPolygons(sceneData.map_features.carpark_areas, COLORS.carpark_areas, 0.3);
    
    if (layerVisibility.intersections) drawPolygons(sceneData.map_features.intersections, COLORS.intersections, 0.15);
    if (layerVisibility.crosswalks) drawPolygons(sceneData.map_features.crosswalks, COLORS.crosswalks, 0.2);
    if (layerVisibility.walkways) drawPolygons(sceneData.map_features.walkways, COLORS.walkways, 0.2);
    if (layerVisibility.lanes_polygons) drawPolygons(sceneData.map_features.lanes_polygons, COLORS.lanes_polygons, 0.2);
    if (layerVisibility.lane_groups_polygons) drawPolygons(sceneData.map_features.lane_groups_polygons, COLORS.lane_groups_polygons, 0.2);
    if (layerVisibility.stop_polygons) drawPolygons(sceneData.map_features.stop_polygons, COLORS.stop_polygons, 0.5);

    if (layerVisibility.baseline_paths) drawPolylines(sceneData.map_features.baseline_paths, COLORS.baseline_paths, 0.3, 0.5);
    if (layerVisibility.lane_connectors) drawPolylines(sceneData.map_features.lane_connectors, COLORS.lane_connectors, 0.3, 0.4);
    if (layerVisibility.boundaries) drawPolylines(sceneData.map_features.boundaries, COLORS.boundaries, 0.5, 0.8);
    if (layerVisibility.lane_group_connectors) drawPolygons(sceneData.map_features.lane_group_connectors, COLORS.lane_group_connectors, 0.2);

    // Goal
    if (sceneData.scene.goal_pose) {
        drawGoal(sceneData.scene.goal_pose);
    }

    // Ego 궤적
    if (layerVisibility.ego_trajectory) drawEgoTrajectory();

    // Objects 궤적
    if (layerVisibility.objects_trajectory) drawObjectsTrajectory();

    // 현재 프레임 객체
    if (allFrames[currentStep]) {
        const frame = allFrames[currentStep];
        drawBoxes(frame.boxes);
        if (layerVisibility.traffic_lights) drawTrafficLights(frame.traffic_lights);
    }

    // Ego 차량
    if (layerVisibility.ego && sceneData.ego_trajectory[currentStep]) {
        drawEgoVehicle(sceneData.ego_trajectory[currentStep]);
    }

    // 선택/호버 강조
    if (selectedObject) drawHighlight(selectedObject, '#FF0000');
    if (hoveredObject && hoveredObject !== selectedObject) drawHighlight(hoveredObject, '#FFFF00');

    ctx.restore();
}

function drawHighlight(obj, highlightColor) {
    if (obj.category === 'MapFeature') {
        const f = obj.feature;
        ctx.strokeStyle = highlightColor;
        ctx.lineWidth = 1.5 / viewState.scale;
        ctx.globalAlpha = 1.0;
        
        if (f.polygon && f.polygon.length > 2) {
            ctx.fillStyle = highlightColor;
            ctx.beginPath();
            ctx.moveTo(f.polygon[0][0], f.polygon[0][1]);
            for (let i = 1; i < f.polygon.length; i++) ctx.lineTo(f.polygon[i][0], f.polygon[i][1]);
            ctx.closePath();
            ctx.stroke();
            ctx.globalAlpha = 0.3;
            ctx.fill();
        } else if (f.polyline && f.polyline.length > 1) {
            ctx.beginPath();
            ctx.moveTo(f.polyline[0][0], f.polyline[0][1]);
            for (let i = 1; i < f.polyline.length; i++) ctx.lineTo(f.polyline[i][0], f.polyline[i][1]);
            ctx.stroke();
        }
        ctx.globalAlpha = 1;
        return;
    }

    if (!obj.track_token && obj.category !== 'ego') return; // ignore non-standard

    const x = obj.x || 0;
    const y = obj.y || 0;
    const hl = ((obj.length || 4) / 2) + 0.5;
    const hw = ((obj.width || 2) / 2) + 0.5;
    const yaw = obj.yaw != null ? obj.yaw : (obj.heading || 0);

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(yaw);
    ctx.strokeStyle = highlightColor;
    ctx.lineWidth = 0.25 / viewState.scale;
    ctx.globalAlpha = 0.9;
    ctx.setLineDash([0.5 / viewState.scale, 0.3 / viewState.scale]);
    ctx.strokeRect(-hl, -hw, hl * 2, hw * 2);
    ctx.setLineDash([]);
    ctx.restore();
}

function drawPolylines(features, color, lineWidth, alpha) {
    if (!features || features.length === 0) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth / viewState.scale;
    ctx.globalAlpha = alpha;

    for (const f of features) {
        const pts = f.polyline;
        if (!pts || pts.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();
    }
    ctx.globalAlpha = 1;
}

function drawPolygons(features, color, alpha) {
    if (!features || features.length === 0) return;
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha;

    for (const f of features) {
        const pts = f.polygon;
        if (!pts || pts.length < 3) continue;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath();
        ctx.fill();
    }
    ctx.globalAlpha = 1;
}

function drawEgoTrajectory() {
    const traj = sceneData.ego_trajectory;
    if (!traj || traj.length < 2) return;

    ctx.strokeStyle = '#00d9ff';
    ctx.lineWidth = 0.6 / viewState.scale;
    ctx.globalAlpha = 0.8;
    ctx.beginPath();
    ctx.moveTo(traj[0].x, traj[0].y);
    for (let i = 1; i < traj.length; i++) {
        ctx.lineTo(traj[i].x, traj[i].y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
}

function drawObjectsTrajectory() {
    if (!objectTrajectories || Object.keys(objectTrajectories).length === 0) return;
    
    ctx.lineWidth = 0.3 / viewState.scale;
    ctx.globalAlpha = 0.4;
    
    for (const [token, pts] of Object.entries(objectTrajectories)) {
        if (pts.length < 2) continue;
        
        ctx.strokeStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
            ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
    }
    ctx.globalAlpha = 1;
}

function drawEgoVehicle(ego) {
    ctx.save();
    ctx.translate(ego.x, ego.y);
    ctx.rotate(ego.heading);

    // 차체 (약 5m × 2m)
    const l = 2.5, w = 1.0;
    ctx.fillStyle = COLORS.ego;
    ctx.globalAlpha = 0.7;
    ctx.fillRect(-l, -w, l * 2, w * 2);

    // 진행 방향 표시
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.moveTo(l, 0);
    ctx.lineTo(l - 0.6, 0.4);
    ctx.lineTo(l - 0.6, -0.4);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
}

function drawBoxes(boxes) {
    if (!boxes) return;

    for (const box of boxes) {
        const cat = box.category;
        if (!layerVisibility[cat]) continue;

        const color = COLORS[cat] || COLORS.generic_object;
        ctx.save();
        ctx.translate(box.x, box.y);
        ctx.rotate(box.yaw || 0);

        const hl = (box.length || 4) / 2;
        const hw = (box.width || 2) / 2;

        // 차체 내부 채우기
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.3;
        ctx.fillRect(-hl, -hw, hl * 2, hw * 2);

        // 바운딩 박스 외곽선
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.5 / viewState.scale;
        ctx.globalAlpha = 1.0;
        ctx.strokeRect(-hl, -hw, hl * 2, hw * 2);

        // 진행 방향 마커 (흰색 화살표)
        ctx.fillStyle = '#FFFFFF';
        ctx.globalAlpha = 1.0;
        ctx.beginPath();
        ctx.moveTo(hl, 0);
        ctx.lineTo(hl - 0.4, 0.3);
        ctx.lineTo(hl - 0.4, -0.3);
        ctx.closePath();
        ctx.fill();

        ctx.restore();
    }
    ctx.globalAlpha = 1;
}

function drawTrafficLights(tlList) {
    if (!sceneData || !sceneData.map_features) return;

    // 1. GPKG 맵 상의 물리적 신호등 위치 (있는 경우)를 회색으로 바탕에 그립니다.
    if (sceneData.map_features.traffic_lights) {
        for (const ptRaw of sceneData.map_features.traffic_lights) {
            if (!ptRaw.position) continue;
            const pt = ptRaw.position;
            ctx.fillStyle = '#444444'; // 어두운 회색 (꺼진 등)
            ctx.globalAlpha = 0.5;
            ctx.beginPath();
            ctx.arc(pt[0], pt[1], 1.2, 0, Math.PI * 2);
            ctx.fill();
        }
    }

    if (!tlList || !sceneData.map_features.lane_connectors) return;

    // 2. lane_connector_id → 색상 매핑
    const statusMap = {};
    for (const tl of tlList) {
        statusMap[tl.lane_connector_id] = tl.status;
    }

    // 3. lane_connector의 시작점에 현재 프레임의 동적 신호등 상태를 표시
    for (const lc of sceneData.map_features.lane_connectors) {
        if (!lc.polyline || lc.polyline.length === 0) continue;
        const lcId = lc.id;
        const status = statusMap[lcId];
        if (!status) continue;

        const color = COLORS.traffic_light[status] || COLORS.traffic_light.unknown;
        const pt = lc.polyline[0];

        // 3-1. 통제받는 lane 전체를 해당 신호등 색상으로 눈에 띄게 렌더링
        ctx.beginPath();
        for (let i = 0; i < lc.polyline.length; i++) {
            const lanePt = lc.polyline[i];
            if (i === 0) ctx.moveTo(lanePt[0], lanePt[1]);
            else ctx.lineTo(lanePt[0], lanePt[1]);
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;     // 일반 차선보다 약간 두껍게
        ctx.globalAlpha = 0.65;  // 약간 투명하게 하여 다른 차선과 겹쳐도 보이게
        ctx.stroke();

        // 3-2. 시작점 신호등 위치 원기둥 렌더링
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        // 화면 픽셀 의존적인 작은 크기 대신 실제 월드 좌표 기준 1.5m 반지름 원 (지름 3m)으로 크게 그림
        ctx.arc(pt[0], pt[1], 1.5, 0, Math.PI * 2);
        ctx.fill();
        
        // 시인성을 위해 흰색 테두리 추가
        ctx.lineWidth = 0.5;
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
    }
    ctx.globalAlpha = 1;
}

// ===== 기하학 마우스 위치 판별 Math =====
function isPointNearPolyline(px, py, polyline, radius) {
    if (!polyline || polyline.length < 2) return false;
    for (let i = 0; i < polyline.length - 1; i++) {
        const x1 = polyline[i][0], y1 = polyline[i][1];
        const x2 = polyline[i + 1][0], y2 = polyline[i + 1][1];
        const dist = pointToSegmentDistance(px, py, x1, y1, x2, y2);
        if (dist < radius) return true;
    }
    return false;
}

function pointToSegmentDistance(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSq = dx * dx + dy * dy;

    if (lengthSq === 0) return Math.sqrt((px - x1) ** 2 + (py - y1) ** 2);

    let t = ((px - x1) * dx + (py - y1) * dy) / lengthSq;
    t = Math.max(0, Math.min(1, t));

    const nearestX = x1 + t * dx;
    const nearestY = y1 + t * dy;

    return Math.sqrt((px - nearestX) ** 2 + (py - nearestY) ** 2);
}

function isPointInPolygon(px, py, polygon) {
    if (!polygon || polygon.length < 3) return false;

    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const xi = polygon[i][0], yi = polygon[i][1];
        const xj = polygon[j][0], yj = polygon[j][1];

        if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) {
            inside = !inside;
        }
    }
    return inside;
}

function drawGoal(goal) {
    ctx.save();
    ctx.translate(goal.x, goal.y);

    // 목표 마커 (별 모양)
    ctx.fillStyle = COLORS.goal;
    ctx.globalAlpha = 0.6;
    const r = 2;
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
        const angle = (i * 4 * Math.PI / 5) - Math.PI / 2;
        const x = r * Math.cos(angle);
        const y = r * Math.sin(angle);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();

    ctx.restore();
    ctx.globalAlpha = 1;
}

// ===== 유틸리티 =====
function showLoading(show, text) {
    const overlay = document.getElementById('loading-overlay');
    if (show) {
        overlay.classList.remove('hidden');
        if (text) document.getElementById('loading-text').textContent = text;
    } else {
        overlay.classList.add('hidden');
    }
}
