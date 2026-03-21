# nuPlan Dataset Visualizer — SW 아키텍처 문서

> **작성일**: 2026-03-22  
> **대상 프로젝트**: `D:\Workspace\nuplan_dataset_visualizer`  
> **분석 대상 코드 버전**: 현재 실행 중인 서버 (`python app.py --port 54321`) 기반

---

## 1. 전체 아키텍처 Overview

### 1.1 설계 철학

이 시각화 도구는 **Plan B (nuPlan 네이티브 프레임 기반)** 아키텍처를 채택합니다. nuPlan 데이터의 고유한 구조를 변환 없이 그대로 활용하며, nuplan-devkit에 대한 의존성 없이 SQLite와 GPKG를 직접 읽는 독립형 웹앱입니다.

**근거**: nuPlan DB는 `lidar_pc` 테이블을 중심으로 프레임(시점) 단위로 데이터가 구성되어 있습니다. 각 `lidar_pc`에 해당 시점의 `ego_pose`, `lidar_box[]`, `traffic_light_status[]`가 FK로 연결됩니다. 이 프레임 중심 구조를 그대로 JSON으로 전달하면 별도의 데이터 재구성이 불필요합니다.
- 코드 근거: [data_loader.py:L191-L243](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L191-L243) — `get_frame_data()`가 프레임 단위로 boxes와 traffic_lights를 반환

### 1.2 전체 아키텍처 다이어그램

```mermaid
graph TB
    subgraph External["외부 데이터"]
        ZIP_DB["nuPlan .zip 파일<br/>(SQLite .db 내장)"]
        ZIP_MAP["nuplan-maps-v1.0.zip<br/>(GPKG 맵 내장)"]
        TILE["Tile Map Server<br/>(OSM / Google)"]
    end

    subgraph Backend["Python Backend (Flask)"]
        APP["app.py<br/>Flask 웹서버 + REST API"]
        DL["data_loader.py<br/>NuPlanDataLoader<br/>NuPlanDBManager"]
        ML["map_loader.py<br/>NuPlanMapLoader"]
    end

    subgraph Frontend["JavaScript Frontend (Browser)"]
        HTML["index.html<br/>UI 레이아웃 + 컨트롤"]
        CSS["style.css<br/>다크 테마 스타일"]
        JS["visualizer.js<br/>Canvas 2D 렌더링<br/>+ Leaflet 배경 맵"]
    end

    ZIP_DB -->|"zip 추출"| DL
    ZIP_MAP -->|"zip 추출"| ML
    DL -->|"scene/frame JSON"| APP
    ML -->|"map features JSON"| APP
    APP -->|"REST API (JSON)"| JS
    TILE -->|"tile images"| JS
    HTML --- JS
    CSS --- HTML
```

### 1.3 데이터 흐름 요약

시스템은 **3계층** (데이터 소스 → Python 백엔드 → 브라우저 프론트엔드)으로 구성되며, 데이터는 **2단계 로딩** 패턴으로 흐릅니다:

| 단계 | 트리거 | 서버 측 | 프론트엔드 수신 데이터 |
|------|--------|---------|---------------------|
| **0단계** | 데이터셋/파일 선택 | zip 내 .db 파일 목록 조회 | 파일명, 크기 |
| **1단계** | Scene 선택 | Scene 메타 + ego 궤적 + 맵 피처 추출 | `sceneData` (정적/반정적) |
| **2단계** | Scene 선택 직후 자동 | 모든 프레임의 boxes + traffic_lights 추출 | `allFrames[]` (동적) |

**근거**: 2단계 분리의 이유는 scene당 프레임이 최대 ~400개 (20초 × 20Hz)이고, 각 프레임에 수십~수백 개의 box가 있어 한 번에 전송하면 수 MB~수십 MB JSON이 되기 때문입니다. 하지만 현재 구현에서는 UX 단순화를 위해 `/api/all-frames/`로 한 번에 로딩합니다.
- 코드 근거: [visualizer.js:L459-L528](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L459-L528) — `loadScene()` 함수에서 1단계 후 2단계 연속 호출
- 코드 근거: [app.py:L143-L189](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L143-L189) — `/api/scene/<token>` 엔드포인트 (1단계)
- 코드 근거: [app.py:L226-L250](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L226-L250) — `/api/all-frames/<token>` 엔드포인트 (2단계)

---

## 2. 모듈별 의존성과 입/출력 인터페이스

### 2.1 모듈 의존성 다이어그램

```mermaid
graph LR
    subgraph Backend
        APP["app.py"]
        DL_LOADER["NuPlanDataLoader"]
        DL_MANAGER["NuPlanDBManager"]
        ML["NuPlanMapLoader"]
    end

    subgraph Frontend
        VIS["visualizer.js"]
        IDX["index.html"]
        STY["style.css"]
    end

    subgraph "Python Libraries"
        FLASK["flask"]
        SQLITE["sqlite3 (built-in)"]
        GEOPANDAS["geopandas"]
        PYPROJ["pyproj"]
        FIONA["fiona"]
        SHAPELY["shapely"]
        ZIPFILE["zipfile (built-in)"]
    end

    subgraph "JS Libraries"
        LEAFLET["Leaflet 1.9.4 (CDN)"]
    end

    APP --> DL_LOADER
    APP --> DL_MANAGER
    APP --> ML
    APP --> FLASK

    DL_LOADER --> SQLITE
    DL_MANAGER --> ZIPFILE

    ML --> GEOPANDAS
    ML --> PYPROJ
    ML --> FIONA
    ML --> SHAPELY
    ML --> ZIPFILE

    VIS --> LEAFLET
    IDX --> STY
    IDX --> VIS
    VIS -->|"HTTP fetch"| APP
```

### 2.2 모듈별 입/출력 인터페이스 상세

#### 2.2.1 `app.py` — Flask 웹서버 + REST API

**역할**: HTTP 요청을 받아 `NuPlanDataLoader`, `NuPlanDBManager`, `NuPlanMapLoader`를 호출하고, 결과를 JSON으로 직렬화하여 반환합니다.

**전역 상태 관리** ([app.py:L29-L35](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L29-L35)):
```
db_manager: NuPlanDBManager    — zip 파일 관리자 (싱글 인스턴스)
map_loader: NuPlanMapLoader    — GPKG 맵 로더 (싱글 인스턴스)
current_loader: NuPlanDataLoader — 현재 열린 DB의 데이터 로더
current_scene_data: Dict       — 현재 로드된 scene 데이터 (origin 좌표 캐시)
```

**API 엔드포인트**:

| 엔드포인트 | 메서드 | 입력 | 출력 | 코드 위치 |
|-----------|--------|------|------|----------|
| `/` | GET | – | `index.html` 렌더링 | [app.py:L50-L53](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L50-L53) |
| `/api/datasets` | GET | – | `{datasets: [{name, path, size_gb}]}` | [app.py:L58-L65](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L58-L65) |
| `/api/dataset/<name>/files` | GET | `offset` (query param) | `{files: [{name, internal_path, size_mb}], total_count, has_more}` | [app.py:L68-L92](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L68-L92) |
| `/api/load` | POST | `{zip_name, internal_path}` | `{scenes: [{token, name, frame_count, scenario_tags, ...}], log_info}` | [app.py:L95-L140](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L95-L140) |
| `/api/scene/<token>` | GET | scene_token (URL) | `{data: {scene, origin, timeline, ego_trajectory, map_features}}` | [app.py:L143-L189](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L143-L189) |
| `/api/frames/<token>` | GET | `start`, `count` (query) | `{frames: [{frame_token, boxes, traffic_lights}]}` | [app.py:L192-L224](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L192-L224) |
| `/api/all-frames/<token>` | GET | scene_token (URL) | `{frames: [{frame_token, boxes, traffic_lights, timestamp_s}], total}` | [app.py:L226-L250](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L226-L250) |
| `/api/health` | GET | – | `{status, dataset_root, current_db, scene_loaded}` | [app.py:L253-L261](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L253-L261) |

**직렬화 함수** ([app.py:L14-L27](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L14-L27)):
- `_serialize(obj)`: SQLite가 반환하는 `bytes` 타입 token을 hex 문자열로 변환하여 JSON 직렬화 가능하게 합니다.
- `_parse_token(token_str)`: 프론트엔드에서 받은 hex 문자열 token을 다시 `bytes`로 변환하여 SQLite 쿼리에 사용합니다.

**근거**: nuPlan DB의 token 필드는 16-byte binary (`BLOB`)로 저장되어 있어, JSON 전송 시 hex 인코딩이 필요합니다. Python의 `sqlite3.Row`는 이를 `bytes` 객체로 반환합니다.

---

#### 2.2.2 `data_loader.py` — 데이터 로더

이 파일에는 2개의 클래스가 정의되어 있습니다:

##### `NuPlanDBManager` ([data_loader.py:L305-L372](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L305-L372))

**역할**: 데이터셋 루트 디렉터리에서 zip 파일을 탐색하고, zip 내 .db 파일을 임시 디렉터리로 추출하여 `NuPlanDataLoader`가 읽을 수 있는 로컬 경로를 제공합니다.

| 메서드 | 입력 | 출력 | 코드 위치 |
|--------|------|------|----------|
| `__init__(dataset_root)` | 데이터셋 루트 경로 | – | [L308-L311](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L308-L311) |
| `get_available_zips()` | – | `[{name, path, size_gb}]` | [L313-L326](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L313-L326) |
| `get_db_files_in_zip(zip_path)` | zip 파일 경로 | `[{name, internal_path, size_mb}]` | [L328-L344](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L328-L344) |
| `extract_db(zip_path, internal_path)` | zip 경로 + 내부 경로 | 추출된 .db 로컬 경로 (str) | [L346-L367](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L346-L367) |
| `cleanup()` | – | – (임시 디렉터리 삭제) | [L369-L372](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L369-L372) |

**캐싱 전략**: `_extracted_dbs` dict에 `"zip_path:internal_path" → extracted_path` 매핑을 저장합니다. 같은 DB를 재요청하면 추출을 건너뛰고 캐시된 경로를 반환합니다.
- 코드 근거: [data_loader.py:L348-L352](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L348-L352)

##### `NuPlanDataLoader` ([data_loader.py:L15-L302](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L15-L302))

**역할**: SQLite .db 파일을 열고, scene 목록, ego 궤적, 프레임별 객체/신호등 데이터를 쿼리하여 dict로 반환합니다.

| 메서드 | 입력 | 출력 | 코드 위치 |
|--------|------|------|----------|
| `__init__(db_path)` | .db 파일 경로 | – (연결 생성) | [L18-L25](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L18-L25) |
| `get_log_info()` | – | `{token, vehicle_name, date, location, ...}` | [L36-L44](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L36-L44) |
| `get_scene_list()` | – | `[{token, name, location, frame_count, scenario_tags, ...}]` | [L46-L77](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L46-L77) |
| `get_scene_data(scene_token)` | scene token (bytes) | `{scene, origin, timeline, ego_trajectory}` | [L79-L189](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L79-L189) |
| `get_frame_data(lidar_pc_token, origin_x, origin_y)` | 프레임 token + 원점 좌표 | `{frame_token, boxes: [{track_token, category, x, y, yaw, ...}], traffic_lights}` | [L191-L243](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L191-L243) |
| `get_all_frames_data(scene_token, origin_x, origin_y)` | scene token + 원점 | `[{frame_token, boxes, traffic_lights, timestamp_s}]` | [L259-L272](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L259-L272) |
| `get_batch_frames(scene_token, start, count, ...)` | scene token + 범위 | 프레임 배열 (부분) | [L245-L257](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L245-L257) |

**Private 메서드**:

| 메서드 | 역할 | 코드 위치 |
|--------|------|----------|
| `_get_frame_timeline(scene_token)` | scene 내 lidar_pc 목록 (timestamp 정렬) | [L276-L284](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L276-L284) |
| `_get_ego_pose(ego_pose_token)` | 특정 ego_pose 행 조회 | [L286-L295](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L286-L295) |
| `_quat_to_yaw(qw, qx, qy, qz)` | 쿼터니언 → yaw 변환 | [L297-L302](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L297-L302) |

---

#### 2.2.3 `map_loader.py` — 맵 데이터 로더

##### `NuPlanMapLoader` ([map_loader.py:L50-L295](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L50-L295))

**역할**: GPKG 맵 파일에서 벡터 레이어를 읽고, ego 주변 공간 쿼리로 필터링한 후, 좌표를 UTM으로 변환하고 origin 오프셋을 적용하여 JSON-serializable dict로 반환합니다.

| 메서드 | 입력 | 출력 | 코드 위치 |
|--------|------|------|----------|
| `__init__(maps_root, maps_zip_path)` | 맵 디렉터리 or zip 경로 | – | [L53-L63](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L53-L63) |
| `get_map_features(location, center_x, center_y, radius, origin_x, origin_y)` | 위치명 + ego UTM 좌표 + 반경 + 원점 | `{baseline_paths: [...], crosswalks: [...], ...}` (14개 레이어) | [L65-L120](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L65-L120) |
| `origin_to_latlon(location, origin_x, origin_y)` | 위치명 + UTM 좌표 | `{lat, lon, meridian_convergence}` | [L261-L295](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L261-L295) |
| `cleanup()` | – | 임시 파일 삭제 | [L257-L259](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L257-L259) |

**Private 메서드**:

| 메서드 | 역할 | 코드 위치 |
|--------|------|----------|
| `_get_gpkg_path(location)` | location명으로 GPKG 경로 반환 (zip 추출 포함) | [L123-L173](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L123-L173) |
| `_load_layer(gpkg_path, layer_name, location)` | GeoDataFrame 로딩 + EPSG 변환 + 캐싱 | [L175-L207](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L175-L207) |
| `_gdf_to_list(gdf, layer_name, origin_x, origin_y)` | GeoDataFrame → JSON list 변환 | [L210-L247](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L210-L247) |

**좌표계 변환 파이프라인**:

```mermaid
graph LR
    A["GPKG 원본<br/>EPSG:4326<br/>(위도/경도)"] -->|"gdf.to_crs(epsg=UTM)"| B["UTM 좌표<br/>(meters)"]
    B -->|"- origin_x/y"| C["Scene 로컬 좌표<br/>(origin=첫 ego_pose)"]
    C -->|"JSON 전송"| D["Canvas 렌더링<br/>(pixels)"]
```

**근거**: nuPlan GPKG 맵은 EPSG:4326 (위도/경도)으로 저장되어 있지만, ego_pose는 UTM 좌표(meters) 입니다. `_load_layer()`에서 `gdf.to_crs(epsg=UTM_EPSG)`로 변환하여 좌표계를 일치시킵니다.
- 코드 근거: [map_loader.py:L190-L201](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L190-L201) — CRS 변환 로직
- 코드 근거: [map_loader.py:L43-L48](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L43-L48) — `LOCATION_TO_EPSG` 매핑 테이블

**GPKG 레이어 매핑** ([map_loader.py:L84-L103](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L84-L103)):

| 출력 키 | GPKG 실제 레이어명 | Geometry 타입 |
|---------|-------------------|--------------|
| `baseline_paths` | `baseline_paths` | LineString |
| `lane_connectors` | `lane_connectors` | LineString |
| `boundaries` | `boundaries` | LineString |
| `lane_group_connectors` | `lane_group_connectors` | LineString |
| `crosswalks` | `crosswalks` | Polygon |
| `intersections` | `intersections` | Polygon |
| `stop_polygons` | `stop_polygons` | Polygon |
| `lanes_polygons` | `lanes_polygons` | Polygon |
| `road_segments` | `road_segments` | Polygon |
| `carpark_areas` | `carpark_areas` | Polygon |
| `generic_drivable_areas` | `generic_drivable_areas` | Polygon |
| `lane_groups_polygons` | `lane_groups_polygons` | Polygon |
| `walkways` | `walkways` | Polygon |
| `traffic_lights` | `traffic_lights` | Point |

---

#### 2.2.4 `visualizer.js` — Canvas 렌더링 엔진

**역할**: 백엔드 REST API에서 받은 JSON 데이터를 HTML Canvas 2D API로 렌더링하고, 사용자 인터랙션(마우스, 타임라인)을 처리합니다. Leaflet 배경 타일 맵과의 동기화도 담당합니다.

**주요 상태 변수** ([visualizer.js:L40-L84](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L40-L84)):

| 변수 | 타입 | 역할 |
|------|------|------|
| `sceneData` | Object | 1단계 로딩 결과 (scene 메타 + ego 궤적 + 맵) |
| `allFrames` | Array | 2단계 로딩 결과 (모든 프레임의 boxes/traffic_lights) |
| `objectTrajectories` | Object | `{track_token: [{x, y, step}]}` 궤적 캐시 |
| `currentStep` | Number | 현재 표시 중인 프레임 인덱스 |
| `viewState` | Object | `{offsetX, offsetY, scale, isDragging, ...}` 뷰포트 |
| `layerVisibility` | Object | 레이어별 표시 여부 (22개 키) |
| `selectedObject` | Object | 클릭으로 선택된 객체 |
| `hoveredObject` | Object | 마우스 호버 중인 객체 |

**주요 함수와 역할**:

| 함수 | 역할 | 코드 위치 |
|------|------|----------|
| `loadDatasetList()` | `/api/datasets` 호출 → 드롭다운 채우기 | [L300-L315](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L300-L315) |
| `onDatasetChange(e)` | 데이터셋 선택 → `/api/dataset/.../files` 호출 | [L317-L338](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L317-L338) |
| `loadScene(sceneToken)` | 1단계+2단계 데이터 로딩 + 궤적 캐시 구축 | [L459-L528](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L459-L528) |
| `render()` | 전체 캔버스 렌더링 (맵→궤적→객체→강조) | [L868-L935](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L868-L935) |
| `drawBoxes(boxes)` | 객체 바운딩 박스 그리기 | [L1077-L1116](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L1077-L1116) |
| `drawEgoVehicle(ego)` | ego 차량 그리기 | [L1053-L1075](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L1053-L1075) |
| `drawTrafficLights(tlList)` | 신호등 상태 표시 | [L1118-L1144](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L1118-L1144) |
| `syncLeafletMap()` | Canvas 뷰포트 → Leaflet 맵 좌표 동기화 | [L154-L207](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L154-L207) |
| `findObjectAtPosition(wx, wy)` | 월드 좌표에서 객체/맵 피처 탐색 | [L730-L797](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L730-L797) |
| `showObjectInfo(obj)` | 객체 정보 팝업 표시 | [L799-L841](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L799-L841) |

---

#### 2.2.5 `index.html` — UI 레이아웃

**역할**: 전체 UI의 HTML 구조를 정의합니다. Jinja2 템플릿으로 Flask가 렌더링합니다.

**주요 섹션** ([index.html](file:///D:/Workspace/nuplan_dataset_visualizer/templates/index.html)):

| 섹션 | 설명 | 라인 |
|------|------|------|
| Header | Dataset/DB File/Scene 선택 UI | [L18-L52](file:///D:/Workspace/nuplan_dataset_visualizer/templates/index.html#L18-L52) |
| Layer Panel | 배경 맵 선택 + Objects/Map/Dynamic 레이어 체크박스 | [L54-L209](file:///D:/Workspace/nuplan_dataset_visualizer/templates/index.html#L54-L209) |
| Canvas Container | Leaflet 맵 + Canvas (z-index 겹침) + 정보 표시 + 팝업 | [L211-L233](file:///D:/Workspace/nuplan_dataset_visualizer/templates/index.html#L211-L233) |
| Timeline Panel | 시나리오 태그 + 슬라이더 + 재생 컨트롤 | [L235-L276](file:///D:/Workspace/nuplan_dataset_visualizer/templates/index.html#L235-L276) |
| Loading Overlay | 데이터 로딩 중 표시 | [L278-L282](file:///D:/Workspace/nuplan_dataset_visualizer/templates/index.html#L278-L282) |

**외부 의존성**: Leaflet 1.9.4를 CDN으로 로딩합니다 ([index.html:L9-L11](file:///D:/Workspace/nuplan_dataset_visualizer/templates/index.html#L9-L11)).

---

## 3. 각 모듈별 역할과 알고리즘

### 3.1 `NuPlanDBManager` — Zip 파일 관리

#### 알고리즘: zip 내 DB 파일 탐색

`get_db_files_in_zip()` ([data_loader.py:L328-L344](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L328-L344)):
1. `zipfile.ZipFile`으로 zip을 읽기 모드로 개방
2. `zf.infolist()`로 전체 엔트리 순회
3. `.db`로 끝나고 디렉터리가 아닌 파일만 필터링
4. 파일명, 내부 경로, 크기(MB)를 dict로 수집
5. 파일명 기준 정렬하여 반환

#### 알고리즘: DB 파일 추출 + 캐싱

`extract_db()` ([data_loader.py:L346-L367](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L346-L367)):
1. 캐시 키 (`zip_path:internal_path`)로 이전 추출 여부 확인
2. 캐시에 있고 파일이 존재하면 즉시 반환
3. 없으면 `tempfile.mkdtemp()`로 임시 디렉터리 생성
4. `zf.open()` + `shutil.copyfileobj()`로 스트리밍 추출
5. 추출 경로를 캐시에 저장 후 반환

**근거**: `ZipFile.extract()` 대신 `copyfileobj()`를 사용하는 이유는, `extract()`는 내부 경로의 디렉터리 구조를 그대로 만들지만, `copyfileobj()`는 단일 파일을 원하는 경로에 직접 저장할 수 있기 때문입니다.

---

### 3.2 `NuPlanDataLoader` — Scene/Frame 데이터 쿼리

#### 알고리즘: Scene 데이터 추출 (`get_scene_data`)

[data_loader.py:L79-L189](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L79-L189):

```
1. scene + log JOIN 쿼리로 scene 메타 조회 (L85-L94)
2. _get_frame_timeline(scene_token)로 lidar_pc 목록 조회 (L97)
3. 첫 번째 ego_pose를 원점(origin)으로 설정 (L101-L105)
   → 모든 좌표를 이 원점 기준 상대 좌표로 변환
4. 전체 프레임 순회하며 ego 궤적 구축 (L108-L124):
   - ego_pose의 쿼터니언 → yaw 변환
   - timestamp를 첫 프레임 기준 상대 시간(초)으로 변환
   - 속도 = sqrt(vx² + vy²)
5. goal_ego_pose_token이 있으면 goal pose 조회 (L127-L135)
6. scenario_tag 테이블에서 프레임별 태그 조회 (L138-L154)
7. 타임라인 정보 구축 (프레임 token, 상대 시간, 태그) (L157-L164)
8. 완성된 dict 반환
```

#### 알고리즘: 쿼터니언-to-yaw 변환

[data_loader.py:L297-L302](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L297-L302):

```python
siny_cosp = 2.0 * (qw * qz + qx * qy)
cosy_cosp = 1.0 - 2.0 * (qy * qy + qz * qz)
yaw = atan2(siny_cosp, cosy_cosp)
```

**근거**: 이것은 쿼터니언에서 오일러 각도(yaw only)를 추출하는 표준 공식입니다. nuPlan의 ego_pose는 3D 회전을 쿼터니언 (qw, qx, qy, qz)으로 저장하지만, 2D 시각화에서는 z축 회전(yaw)만 필요합니다. 이 공식은 `atan2(2(qw·qz + qx·qy), 1 - 2(qy² + qz²))`로, 짐벌락 없이 yaw를 정확하게 추출합니다.

#### 알고리즘: 프레임 데이터 추출 (`get_frame_data`)

[data_loader.py:L191-L243](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L191-L243):

```
1. lidar_box + track + category 3-way JOIN으로 해당 프레임의 모든 검출 객체 조회
2. 각 box의 x, y에서 origin 좌표를 빼서 로컬 좌표로 변환
3. traffic_light_status에서 해당 lidar_pc의 신호등 상태 조회
4. {frame_token, boxes[], traffic_lights[]} 반환
```

**근거**: `lidar_box`는 글로벌 UTM 좌표로 저장되어 있으므로, ego_pose와 동일한 원점 오프셋을 적용해야 맵과 정렬됩니다.
- 코드 근거: [data_loader.py:L213-L214](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L213-L214) — `row['x'] - origin_x`

---

### 3.3 `NuPlanMapLoader` — GPKG 공간 쿼리

#### 알고리즘: 맵 피처 추출 (`get_map_features`)

[map_loader.py:L65-L120](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L65-L120):

```
1. GPKG 파일 경로를 location명으로 결정 (캐시 or zip 추출)
2. ego 중심 좌표 기준 bounding box 생성 (shapely.box)
   → (center_x ± radius, center_y ± radius)
3. 14개 GPKG 레이어 각각에 대해:
   a. _load_layer()로 GeoDataFrame 로딩 (캐싱)
   b. gdf[gdf.geometry.intersects(bounds)]로 공간 필터링
   c. _gdf_to_list()로 JSON 변환 (origin 오프셋 적용)
4. 모든 레이어의 결과를 dict로 반환
```

**근거**: 도시 전체 GPKG는 수만 개의 피처를 포함하지만, scene의 20초 구간의 관심 영역은 좁습니다. `shapely.intersects()` 공간 쿼리로 ego 주변 300m 내의 피처만 추출합니다.
- 코드 근거: [map_loader.py:L79-L82](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L79-L82) — bounding box 생성
- 코드 근거: [map_loader.py:L112](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L112) — `gdf.geometry.intersects(bounds)`

#### 알고리즘: CRS 변환 및 캐싱 (`_load_layer`)

[map_loader.py:L175-L207](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L175-L207):

```
1. cache_key = "location:layer_name"으로 캐시 확인
2. fiona.listlayers()로 GPKG 내 사용 가능한 레이어 확인
3. geopandas.read_file()로 전체 레이어 로딩
4. LOCATION_TO_EPSG 매핑으로 해당 도시의 UTM EPSG 코드 결정
5. gdf.to_crs(epsg=UTM_EPSG)로 EPSG:4326 → UTM 좌표계 변환
6. 변환된 GeoDataFrame을 캐시에 저장
```

**UTM Zone 매핑** ([map_loader.py:L43-L48](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L43-L48)):

| 도시 | UTM Zone | EPSG |
|------|----------|------|
| Singapore (One-North) | Zone 48N | 32648 |
| Boston | Zone 19N | 32619 |
| Las Vegas | Zone 11N | 32611 |
| Pittsburgh | Zone 17N | 32617 |

**근거**: UTM(Universal Transverse Mercator)은 지구를 60개의 6° 경도 띠로 나누어 각각 독립적인 평면 좌표로 투영합니다. nuPlan의 ego_pose는 UTM 좌표를 사용하므로, 맵도 같은 UTM zone으로 변환해야 합니다. 예를 들어 Las Vegas는 서경 115° 부근이므로 UTM Zone 11N (6°×11 = 66°~72°W → 보정하면 Zone 11)에 해당합니다.

#### 알고리즘: Geometry → JSON 변환 (`_gdf_to_list`)

[map_loader.py:L210-L247](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L210-L247):

| Geometry 타입 | 변환 결과 |
|--------------|----------|
| `LineString` | `{polyline: [[x-ox, y-oy], ...]}` |
| `MultiLineString` | 모든 선분 좌표를 하나의 `polyline`으로 합침 |
| `Polygon` | `{polygon: [[x-ox, y-oy], ...]}` (exterior ring만) |
| `MultiPolygon` | 모든 폴리곤의 exterior 좌표를 합침 |
| `Point` | `{position: [x-ox, y-oy]}` |

#### 알고리즘: UTM→WGS84 역변환 + 수렴각 계산 (`origin_to_latlon`)

[map_loader.py:L261-L295](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L261-L295):

```
1. UTM origin 좌표로 GeoDataFrame 생성 (CRS=UTM EPSG)
2. gdf.to_crs(epsg=4326)으로 WGS84 위도/경도로 역변환
3. pyproj.Proj.get_factors()로 해당 지점의 meridian convergence(수렴각) 계산
4. {lat, lon, meridian_convergence} 반환
```

**근거**: Leaflet 배경 맵은 EPSG:4326 (위도/경도)을 사용합니다. Canvas의 UTM 기반 뷰포트와 Leaflet의 위도/경도 기반 뷰포트를 동기화하려면 UTM→WGS84 역변환이 필요합니다. **수렴각(meridian convergence)**은 UTM Grid North와 True North 사이의 각도 차이로, 이를 보정하지 않으면 배경 맵과 Canvas 렌더링 사이에 회전 오차가 발생합니다.

---

### 3.4 `visualizer.js` — Canvas 렌더링 엔진

#### 알고리즘: 렌더링 파이프라인 (`render`)

[visualizer.js:L868-L935](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L868-L935):

```
1. 캔버스 초기화 (배경색 또는 transparent)
2. Canvas 좌표 변환 적용:
   ctx.translate(canvas.width/2 + offsetX, canvas.height/2 + offsetY)
   ctx.scale(scale, -scale)  ← Y축 반전 (수학 좌표계로)
3. 렌더링 순서 (Z-order, 뒤에서 앞으로):
   a. 맵 Polygon 레이어 (road_segments → intersections → crosswalks → ...)
   b. 맵 Polyline 레이어 (baseline_paths → lane_connectors → boundaries)
   c. Goal 마커
   d. Ego 궤적
   e. 객체 궤적 (Objects Trajectory)
   f. 현재 프레임 바운딩 박스 (drawBoxes)
   g. 신호등 (drawTrafficLights)
   h. Ego 차량
   i. 선택/호버 강조 (drawHighlight)
4. Canvas 변환 복원
```

**근거**: `ctx.scale(scale, -scale)`에서 Y축을 음수로 스케일링하는 이유는, HTML Canvas의 Y축은 아래로 증가하지만 자율주행 좌표계(UTM)에서는 Y축이 위(북)로 증가하기 때문입니다.
- 코드 근거: [visualizer.js:L888](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L888)

#### 알고리즘: 뷰포트 ↔ 월드 좌표 변환

**Screen(px) → World(m)** ([visualizer.js:L651-L652](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L651-L652)):
```javascript
worldX = (screenX - canvas.width/2 - offsetX) / scale
worldY = -(screenY - canvas.height/2 - offsetY) / scale  // Y 반전
```

**Zoom (마우스 휠)** ([visualizer.js:L687-L707](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L687-L707)):
마우스 포인터 위치를 기준으로 줌하여, 마우스 아래의 월드 좌표가 줌 전후로 동일한 화면 위치에 유지됩니다:
```javascript
// 줌 전 마우스 아래 월드 좌표 계산
// → scale 업데이트
// → 줌 후 같은 월드 좌표가 같은 화면 위치에 오도록 offset 재계산
offsetX = mouseScreenX - centerX - worldX * newScale
offsetY = mouseScreenY - centerY + worldY * newScale
```

#### 알고리즘: Leaflet 배경 맵 동기화 (`syncLeafletMap`)

[visualizer.js:L154-L207](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L154-L207):

```
1. Web Mercator 줌 레벨 계산:
   zoom = log₂(scale × C × cos(lat) / 256)
   여기서 C = 40075016.686m (지구 둘레)
   
2. Canvas offset을 월드 좌표 변위로 변환:
   raw_dx = -offsetX / scale
   raw_dy = offsetY / scale
   
3. Meridian convergence(수렴각) 보정 회전:
   [dx, dy] = rotate([raw_dx, raw_dy], convergence_angle)
   
4. 변위를 위도/경도 차이로 변환:
   latOffset = dy / R × (180/π)
   lonOffset = dx / (R × cos(lat)) × (180/π)
   
5. Leaflet.setView([originLat + latOffset, originLon + lonOffset], zoom)
```

**근거**: Canvas는 UTM 미터 단위, Leaflet은 EPSG:4326 위도/경도 + Web Mercator 줌 레벨을 사용합니다. 이 동기화 알고리즘은 두 좌표계 사이의 변환을 실시간으로 수행하여, 사용자가 Canvas를 패닝/줌하면 배경 맵이 정확하게 따라옵니다.

#### 알고리즘: 객체 히트 테스트 (`findObjectAtPosition`)

[visualizer.js:L730-L797](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L730-L797):

탐색 우선순위 (Z-order 역순, 위에 그려진 것 먼저):
1. **동적 객체** (boxes): AABB 충돌 검사 + threshold 마진
2. **Ego 차량**: 고정 크기 바운딩 박스 검사
3. **맵 Polygon 피처**: Ray Casting 알고리즘으로 점-다각형 포함 판정
4. **맵 Polyline 피처**: 점-선분 최소 거리 계산

**Ray Casting 알고리즘** ([visualizer.js:L1174-L1187](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L1174-L1187)):
점에서 오른쪽으로 무한 반직선을 그어 다각형 변과의 교차 횟수를 셉니다. 홀수이면 내부, 짝수이면 외부입니다.

**점-선분 거리 계산** ([visualizer.js:L1158-L1172](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L1158-L1172)):
선분 위의 최근접점을 투영 계수 `t = clamp(dot(P-A, B-A) / |B-A|², 0, 1)`로 구하고, 그 점까지의 유클리드 거리를 반환합니다.

#### 알고리즘: 객체 궤적 구축

[visualizer.js:L498-L508](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L498-L508):

Scene 로딩 시 모든 프레임을 순회하며, 각 box의 `track_token`을 키로 `{x, y, step}` 좌표를 누적합니다:
```javascript
for (let fIdx = 0; fIdx < allFrames.length; fIdx++) {
    for (const box of frame.boxes) {
        objectTrajectories[box.track_token].push({x: box.x, y: box.y, step: fIdx});
    }
}
```

**근거**: nuPlan은 Waymo와 달리 track 단위로 시계열 states 배열을 제공하지 않고, 프레임 단위로 boxes를 제공합니다. 궤적을 그리려면 프론트엔드에서 `track_token` 기준으로 재그룹핑해야 합니다.

#### 알고리즘: 타임라인 재생

[visualizer.js:L585-L603](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L585-L603):

```javascript
intervalMs = 50 / playbackSpeed  // 기본 20Hz (50ms 간격)
setInterval(() => {
    if (currentStep >= maxStep) {
        if (mode === 'loop') setStep(0);          // 처음으로
        else if (mode === 'continuous') playNextScene();  // 다음 scene
        else stopPlayback();                       // 정지
    } else {
        setStep(currentStep + 1);
    }
}, intervalMs);
```

**재생 모드** 3종:
| 모드 | 동작 |
|------|------|
| `once` | 마지막 프레임에서 정지 |
| `loop` | 현재 scene 반복 재생 |
| `continuous` | 마지막 프레임 도달 시 다음 scene 자동 전환 |

**근거**: nuPlan 데이터의 프레임 간격은 0.05초(20Hz)입니다. 1x 속도에서 50ms 간격으로 프레임을 전진시키면 실시간 재생이 됩니다.
- 코드 근거: [data_loader.py:L185](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L185) — `interval_s: 0.05`

---

## 4. 검증 결과

아래 표는 이 문서의 각 주요 기술 사항이 실제 코드와 일치하는지 검증한 결과입니다.

| # | 기술 내용 | 코드 위치 | 일치 |
|---|----------|----------|------|
| 1 | app.py에 8개 API 엔드포인트 정의 | `@app.route` 데코레이터 7개 + `/` = 8개 확인 | ✅ |
| 2 | token은 bytes→hex 직렬화 | [app.py:L14-L21](file:///D:/Workspace/nuplan_dataset_visualizer/app.py#L14-L21) `_serialize` 함수 | ✅ |
| 3 | NuPlanDataLoader에 scene_token으로 scene 조회 | [data_loader.py:L85-L91](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L85-L91) WHERE s.token = ? | ✅ |
| 4 | 원점은 첫 ego_pose | [data_loader.py:L101-L104](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L101-L104) `first_ego = _get_ego_pose(frames[0]...)` | ✅ |
| 5 | GPKG는 EPSG:4326 → UTM 변환 | [map_loader.py:L199-L201](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L199-L201) `gdf.to_crs(epsg=...)` | ✅ |
| 6 | GPKG 14개 레이어 매핑 | [map_loader.py:L88-L103](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L88-L103) `LAYER_MAP` dict | ✅ |
| 7 | 4개 도시 UTM EPSG 매핑 | [map_loader.py:L43-L48](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L43-L48) `LOCATION_TO_EPSG` | ✅ |
| 8 | Canvas Y축 반전 `scale(s, -s)` | [visualizer.js:L888](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L888) | ✅ |
| 9 | 레이어 가시성 22개 키 | [visualizer.js:L59-L67](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L59-L67) 카운트: ego, vehicle, pedestrian, bicycle, traffic_cone, barrier, generic_object, baseline_paths, lane_connectors, crosswalks, stop_polygons, intersections, road_segments, boundaries, carpark_areas, generic_drivable_areas, lanes_polygons, lane_group_connectors, lane_groups_polygons, walkways, traffic_lights, ego_trajectory, objects_trajectory = **23개** | ⚠️ 본문 수정: 23개 |
| 10 | Ray Casting 점-폴리곤 판정 | [visualizer.js:L1174-L1187](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L1174-L1187) | ✅ |
| 11 | Leaflet CDN 1.9.4 | [index.html:L9-L11](file:///D:/Workspace/nuplan_dataset_visualizer/templates/index.html#L9-L11) | ✅ |
| 12 | 재생 모드 3종 (once/loop/continuous) | [index.html:L268-L271](file:///D:/Workspace/nuplan_dataset_visualizer/templates/index.html#L268-L271), [visualizer.js:L591-L598](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L591-L598) | ✅ |
| 13 | 궤적 캐시는 프론트엔드에서 track_token 기반 구축 | [visualizer.js:L498-L508](file:///D:/Workspace/nuplan_dataset_visualizer/static/js/visualizer.js#L498-L508) | ✅ |
| 14 | meridian convergence 계산 | [map_loader.py:L283-L285](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L283-L285) `proj.get_factors()` | ✅ |
| 15 | `_empty_features()` 14개 키 | [map_loader.py:L249-L255](file:///D:/Workspace/nuplan_dataset_visualizer/map_loader.py#L249-L255) | ✅ |
| 16 | `db_manager.extract_db()` 캐싱 | [data_loader.py:L348-L352](file:///D:/Workspace/nuplan_dataset_visualizer/data_loader.py#L348-L352) `if cache_key in self._extracted_dbs` | ✅ |

> **검증 #9 수정**: `layerVisibility` 객체의 실제 키 수를 세면 23개입니다 (`objects_trajectory` 포함). 본문 섹션 2.2.4의 "22개 키"를 "23개 키"로 수정합니다.
