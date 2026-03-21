# 🚗 nuPlan Dataset Visualizer

nuPlan 자율주행 데이터셋의 시계열 데이터를 웹 브라우저에서 시각화하는 도구입니다.  
[Waymo Open Motion Dataset Visualizer](https://waymo.com/open/tools/motion-dataset-visualizer/)에 착안하여, nuPlan 데이터의 고유한 프레임 기반 구조를 그대로 활용하는 시각화 웹앱입니다.

## 개요

nuPlan v1.1 데이터셋의 `.db` (SQLite) 파일과 `.gpkg` (GeoPackage) 맵 데이터를 읽어,  
Ego 차량, 주변 객체, 도로 지도, 신호등 상태를 **Canvas 2D 기반으로 실시간 시각화**합니다.

### 주요 기능

| 기능 | 설명 |
|------|------|
| **데이터셋 탐색** | zip 파일 내 DB 파일 브라우징 및 선택 |
| **Scene 시각화** | ego 차량, 차량/보행자/자전거/교통콘/방호벽 등 7종 객체 표시 |
| **지도 렌더링** | baseline paths, lane connectors, crosswalks, stop areas, intersections |
| **신호등 상태** | 프레임별 교통 신호등 색상 표시 |
| **타임라인 재생** | 20Hz 프레임 재생/일시정지/속도 조절/반복 모드 |
| **마우스 인터랙션** | 패닝(드래그), 줌(휠), 객체 클릭 시 상세 정보 팝업 |
| **시나리오 태그** | 각 scene의 시나리오 태그(~70종) 표시 |
| **Ego 궤적** | 과거 궤적(실선) + 미래 궤적(점선) 구분 표시 |
| **Goal Pose** | scene의 목표 지점 표시 |
| **배경 지도** | OpenStreetMap / Google Satellite / Google Hybrid 오버레이 |

### 스크린샷

**다크 테마 모드** — 맵 레이어, 객체, 궤적, 시나리오 태그, 타임라인 태그 마커를 포함한 전체 UI
![다크 테마 모드 전체 UI](docs/testshot.png)

**위성 지도 오버레이** — Google Satellite 배경 위에 nuPlan 데이터를 겹쳐 표시하고, 교차로(intersection) 피처를 클릭하여 상세 정보 팝업을 확인하는 화면
![위성 지도 오버레이 + 교차로 선택 팝업](docs/testshot2.png)

---

## 시스템 요구 사항

- **Python** 3.9 이상
- **nuPlan v1.1 데이터셋** (zip 형태)
  - 데이터 zip: `nuplan-v1.1_mini.zip`, `nuplan-v1.1_train_*.zip` 등
  - 맵 zip: `nuplan-maps-v1.0.zip`
- **OS**: Windows / Linux / macOS

> ⚠️ nuplan-devkit 설치는 **불필요**합니다. 이 프로그램은 독립적으로 SQLite와 GPKG 파일을 직접 읽습니다.

---

## 설치

### 1. 저장소 준비

```bash
cd D:\Workspace\nuplan_dataset_visualizer
```

### 2. 의존성 설치

```bash
pip install -r requirements.txt
```

`requirements.txt` 내용:
```
flask>=2.3.0
geopandas>=0.13.0
numpy>=1.24.0
shapely>=2.0.0
fiona>=1.9.0
```

> **참고**: `geopandas`와 `fiona` 설치 시 시스템에 GDAL이 필요할 수 있습니다.  
> Windows에서는 `pip install geopandas`만으로 대부분 자동 설치됩니다.

---

## 사용법

### 1. 서버 실행

```bash
python app.py --port 5000
```

**실행 옵션**:

| 옵션 | 기본값 | 설명 |
|------|-------|------|
| `--port` | `5000` | 웹서버 포트 번호 |
| `--host` | `127.0.0.1` | 호스트 주소 (다른 PC에서 접근하려면 `0.0.0.0`) |
| `--dataset-root` | `I:\nuPlan_Data\nuPlan_v1.1` | nuPlan 데이터셋 루트 경로 |

**실행 예시**:
```bash
# 기본 실행 (localhost:5000)
python app.py

# 커스텀 포트 + 데이터셋 경로
python app.py --port 8080 --dataset-root "D:\Data\nuplan_v1.1"

# 외부 접속 허용
python app.py --host 0.0.0.0 --port 5000
```

**실행 시 콘솔 출력**:
```
============================================================
🚗 nuPlan Dataset Visualizer
============================================================
데이터셋 경로: I:\nuPlan_Data\nuPlan_v1.1
맵 zip: I:\nuPlan_Data\nuPlan_v1.1\nuplan-maps-v1.0.zip

브라우저에서 http://127.0.0.1:5000 으로 접속하세요.
```

### 2. 브라우저 접속

서버 실행 후 웹 브라우저에서 `http://localhost:5000` (또는 설정한 포트)으로 접속합니다.

### 3. 데이터 로딩 순서

```
Step 1: Dataset 선택 → zip 파일 선택 (예: nuplan-v1.1_mini)
Step 2: DB File 선택 → .db 파일 선택 (예: 2021.07.16.00.51.05_veh-17_01352_01901.db)
Step 3: [Load] 버튼 클릭 → DB 파일이 zip에서 임시 디렉터리로 추출됨
Step 4: Scene 자동 로드 → 맵 + ego 궤적 + 프레임 데이터 로딩
```

> 💡 DB 파일은 zip에서 추출 후 임시 디렉터리에 캐싱되므로, 같은 파일을 다시 로드할 때는 즉시 로딩됩니다.

### 4. 시각화 화면 사용법

#### 뷰포트 조작

| 동작 | 방법 |
|------|------|
| **패닝 (이동)** | 마우스 드래그 |
| **줌 인/아웃** | 마우스 휠 스크롤 |
| **객체 정보 확인** | 객체 위에서 클릭 → 팝업 표시 |
| **좌표 확인** | 화면 하단 좌측에 마우스 월드 좌표 표시 |

#### 타임라인 컨트롤

| 컨트롤 | 설명 |
|--------|------|
| ⏮ | 첫 프레임으로 이동 |
| ◀ | 이전 프레임 |
| ▶ (재생/일시정지) | 타임라인 재생 또는 일시정지 |
| ▶ (다음) | 다음 프레임 |
| ⏭ | 마지막 프레임으로 이동 |
| **Speed** | 재생 속도 (0.25x ~ 5x) |
| **Mode** | 1회 재생 / 반복 재생 |
| **슬라이더** | 드래그하여 원하는 프레임으로 이동 |

#### 레이어 토글

왼쪽 레이어 패널에서 체크박스를 통해 각 레이어의 표시/숨김을 제어합니다:

**Objects** (객체):
- 🟢 Ego Vehicle — 자율주행 차량 (녹색)
- 🔵 Vehicles — 주변 차량 (파란색)
- 🟠 Pedestrians — 보행자 (주황색)
- 🟣 Bicycles — 자전거 (보라색)
- 🔴 Traffic Cones — 교통콘 (빨간색)
- ⚪ Barriers — 방호벽 (회색)
- ⚪ Others — 기타 (연회색)

**Map** (지도):
- Lanes — 차선 중심선 (baseline paths)
- Lane Connectors — 교차로 내 차선 연결
- Crosswalks — 횡단보도
- Stop Lines — 정지선
- Intersections — 교차로 영역

**Dynamic** (동적 요소):
- Traffic Lights — 신호등 상태 (빨강/노랑/초록)
- Ego Trajectory — ego 차량 이동 궤적

#### 객체 정보 팝업

객체를 클릭하면 우측 상단에 상세 정보가 표시됩니다:

| 항목 | 설명 |
|------|------|
| Track | 트랙 토큰 (객체 식별자) |
| Category | 객체 유형 (vehicle, pedestrian 등) |
| Position | (x, y) 좌표 (m, scene 원점 기준) |
| Size | 길이 × 너비 × 높이 (m) |
| Yaw | 방향각 (degree) |
| Speed | 속도 (m/s) |
| Confidence | 검출 신뢰도 (%) |

---

## 아키텍처

### 설계 방식: Plan B — nuPlan 네이티브 프레임 기반 API

이 시각화 도구는 nuPlan의 원래 데이터 구조(프레임 기반)를 변환 없이 그대로 활용합니다.  
별도의 데이터 형식 변환(예: Waymo JSON 형식) 없이, SQLite 쿼리 결과를 거의 그대로 JSON으로 전송합니다.

### 2단계 데이터 로딩

```
[1단계] Scene 로드 (/api/scene/<token>)
  → 메타정보 + ego 전체 궤적 + 맵 피처 (정적 데이터)
  → 한 번 로드 후 캐시

[2단계] Frame 로드 (/api/all-frames/<token>)
  → 모든 프레임의 lidar_box + traffic_light (동적 데이터)
  → 타임라인 재생에 사용
```

### 파일 구조

```
nuplan_dataset_visualizer/
├── app.py              — Flask 웹서버 + REST API (287줄)
├── data_loader.py      — SQLite DB → JSON 데이터 로더 (422줄)
│                         NuPlanDataLoader: scene/frame 데이터 추출
│                         NuPlanDBManager: zip 내 DB 파일 관리
├── map_loader.py       — GPKG 맵 → JSON 데이터 로더 (295줄)
│                         NuPlanMapLoader: 공간 쿼리 기반 맵 추출
├── requirements.txt    — Python 의존성 목록
├── templates/
│   └── index.html      — UI 레이아웃 + 컨트롤
└── static/
    ├── css/style.css   — 다크 테마 UI 스타일링
    └── js/visualizer.js — Canvas 2D 렌더링 + 인터랙션
```

### REST API

| 엔드포인트 | 메서드 | 설명 |
|-----------|--------|------|
| `/` | GET | 메인 시각화 페이지 |
| `/api/datasets` | GET | 데이터셋 zip 파일 목록 |
| `/api/dataset/<name>/files` | GET | zip 내 .db 파일 목록 |
| `/api/load` | POST | .db 파일 로드 → scene 목록 반환 |
| `/api/scene/<token>` | GET | scene 1단계 데이터 (메타 + ego + 맵) |
| `/api/all-frames/<token>` | GET | scene 모든 프레임 데이터 |
| `/api/frames/<token>?start=&count=` | GET | 프레임 배치 로딩 |
| `/api/health` | GET | 서버 상태 확인 |

### 좌표계 처리

- **nuPlan ego_pose**: UTM 글로벌 좌표 (meters)  
- **nuPlan GPKG 맵**: EPSG:4326 (위도/경도)  
- **해결**: 서버에서 맵을 UTM으로 변환 후, scene의 첫 ego_pose를 원점(0,0)으로 오프셋 처리  
- **Canvas**: 모든 좌표가 scene 원점 기준 상대 좌표 (meters)

---

## 데이터 구조 (nuPlan DB)

이 프로그램이 읽는 nuPlan SQLite DB의 핵심 테이블:

| 테이블 | 역할 | 주요 필드 |
|--------|------|----------|
| `log` | 로그 메타 | location, vehicle_name, date |
| `scene` | scene 구분 (최대 20초) | name, goal_ego_pose_token |
| `lidar_pc` | 프레임 타임스탬프 (20Hz) | timestamp, scene_token, ego_pose_token |
| `ego_pose` | 자차 위치/자세 | x, y, z, qw, qx, qy, qz, vx, vy |
| `lidar_box` | 검출된 객체 | x, y, yaw, length, width, track_token |
| `track` | 객체 추적 정보 | category_token |
| `category` | 객체 유형 (7종) | name (vehicle, pedestrian, bicycle...) |
| `traffic_light_status` | 신호등 상태 | lane_connector_id, status |
| `scenario_tag` | 시나리오 태그 (~70종) | type, lidar_pc_token |

---

## 지원 맵 위치

| 위치 | 맵 버전 |
|------|--------|
| Las Vegas (us-nv-las-vegas-strip) | 9.15.1915 |
| Boston (us-ma-boston) | 9.12.1817 |
| Singapore (sg-one-north) | 9.17.1964 |
| Pittsburgh (us-pa-pittsburgh-hazelwood) | 9.17.1937 |

---

## 트러블슈팅

### 맵이 표시되지 않는 경우

1. `nuplan-maps-v1.0.zip`이 `--dataset-root` 경로에 있는지 확인
2. `geopandas`, `fiona`, `pyproj` 설치 확인: `pip install geopandas fiona pyproj`
3. 콘솔에서 `Extracting map for ...` 메시지가 출력되는지 확인

### DB 파일 로딩이 느린 경우

- 처음 로드 시 zip에서 DB 파일을 추출하므로 시간이 소요됩니다 (mini: ~1초, train: ~수초)
- 추출된 파일은 임시 디렉터리에 캐싱되어, 같은 세션에서 재로드 시 즉시 됩니다

### 프레임 데이터 로딩이 느린 경우

- 프레임이 많은 scene (최대 400 프레임)의 경우, 모든 프레임 데이터 로딩에 수 초 소요 가능
- `/api/frames/<token>?start=0&count=50` 배치 API로 부분 로딩 가능

### 포트 충돌

```bash
# 다른 포트 사용
python app.py --port 8080
```

---

## 참고 자료

- [nuPlan Dataset](https://www.nuscenes.org/nuplan) — Motional의 자율주행 계획 데이터셋
- [nuplan-devkit](https://github.com/motional/nuplan-devkit) — 공식 개발 킷
- [nuPlan DB Schema](https://github.com/motional/nuplan-devkit/blob/master/docs/nuplan_schema.md) — DB 스키마 문서
- [Waymo Open Motion Dataset Visualizer](https://waymo.com/open/tools/motion-dataset-visualizer/) — 설계 영감을 준 시각화 도구

---

## 라이선스

이 프로젝트는 연구/교육 목적으로 작성되었습니다.  
nuPlan 데이터셋 사용 시 [nuPlan 데이터셋 라이선스](https://www.nuscenes.org/nuplan)를 준수해 주세요.
