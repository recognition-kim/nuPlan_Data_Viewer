"""
nuPlan Map Data Loader
GPKG 맵 파일에서 시각화에 필요한 벡터 레이어를 추출합니다.
"""

import os
import zipfile
import tempfile
import shutil
from typing import Dict, List, Any, Optional, Tuple

try:
    import geopandas as gpd
    import pyproj
    from shapely.geometry import box as shapely_box
    HAS_GEOPANDAS = True
except ImportError:
    HAS_GEOPANDAS = False
    print("WARNING: geopandas not installed. Map features will not be available.")


# 맵 위치별 버전 정보
MAP_VERSIONS = {
    'sg-one-north': '9.17.1964',
    'us-ma-boston': '9.12.1817',
    'us-nv-las-vegas-strip': '9.15.1915',
    'us-pa-pittsburgh-hazelwood': '9.17.1937',
}

# log.location 값과 맵 이름 매핑
LOCATION_TO_MAP = {
    'sg-one-north': 'sg-one-north',
    'us-ma-boston': 'us-ma-boston',
    'us-nv-las-vegas-strip': 'us-nv-las-vegas-strip',
    'us-pa-pittsburgh-hazelwood': 'us-pa-pittsburgh-hazelwood',
    # 일부 DB에서 다른 형식으로 저장되는 경우
    'singapore': 'sg-one-north',
    'boston': 'us-ma-boston',
    'las_vegas': 'us-nv-las-vegas-strip',
    'pittsburgh': 'us-pa-pittsburgh-hazelwood',
}

LOCATION_TO_EPSG = {
    'sg-one-north': 32648,
    'us-ma-boston': 32619,
    'us-nv-las-vegas-strip': 32611,
    'us-pa-pittsburgh-hazelwood': 32617,
}

class NuPlanMapLoader:
    """nuPlan GPKG 맵 데이터 로더"""
    
    def __init__(self, maps_root: str = None, maps_zip_path: str = None):
        """
        Args:
            maps_root: 압축 해제된 맵 디렉터리 (maps/ 폴더)
            maps_zip_path: 맵 zip 파일 경로
        """
        self.maps_root = maps_root
        self.maps_zip_path = maps_zip_path
        self._temp_dir = None
        self._extracted_gpkg = {}  # {location: gpkg_path}
        self._cached_layers = {}  # {location: {layer_name: GeoDataFrame}}
    
    def get_map_features(self, location: str, center_x: float, center_y: float,
                          radius: float = 200, origin_x: float = 0, origin_y: float = 0) -> Dict[str, List]:
        """
        ego 주변 반경 내의 맵 피처 반환
        """
        if not HAS_GEOPANDAS:
            return self._empty_features()
        
        gpkg_path = self._get_gpkg_path(location)
        print(f"[DEBUG] Location: {location}, GPKG Path: {gpkg_path}")
        if not gpkg_path:
            print(f"Map not found for location: {location}")
            return self._empty_features()
        
        bounds = shapely_box(
            center_x - radius, center_y - radius,
            center_x + radius, center_y + radius
        )
        
        # 출력키 → 실제 GPKG 레이어명 매핑
        # 실제 확인된 GPKG 레이어: baseline_paths, lane_connectors, intersections,
        # crosswalks, lanes_polygons, road_segments, stop_polygons, traffic_lights,
        # walkways, boundaries, carpark_areas, generic_drivable_areas, etc.
        LAYER_MAP = {
            'baseline_paths': 'baseline_paths',
            'carpark_areas': 'carpark_areas',
            'generic_drivable_areas': 'generic_drivable_areas',
            'lane_connectors': 'lane_connectors',
            'intersections': 'intersections',
            'boundaries': 'boundaries',
            'crosswalks': 'crosswalks',
            'lanes_polygons': 'lanes_polygons',
            'lane_group_connectors': 'lane_group_connectors',
            'lane_groups_polygons': 'lane_groups_polygons',
            'road_segments': 'road_segments',
            'stop_polygons': 'stop_polygons',
            'traffic_lights': 'traffic_lights',
            'walkways': 'walkways',
        }
        
        features = {k: [] for k in LAYER_MAP.keys()}
        
        for output_key, gpkg_layer in LAYER_MAP.items():
            try:
                gdf = self._load_layer(gpkg_path, gpkg_layer, location)
                if gdf is not None and len(gdf) > 0:
                    print(f"[DEBUG] {gpkg_layer} total_bounds: {gdf.total_bounds}, target bounds: {bounds.bounds}")
                    nearby = gdf[gdf.geometry.intersects(bounds)]
                    print(f"[DEBUG] Layer {gpkg_layer} loaded successfully. Found {len(nearby)} features in bounds.")
                    features[output_key] = self._gdf_to_list(nearby, output_key, origin_x, origin_y)
                else:
                    print(f"[DEBUG] Layer {gpkg_layer} is empty or not found.")
            except Exception as e:
                print(f"  Warning: Could not load layer '{gpkg_layer}': {e}")
        
        return features

    
    def _get_gpkg_path(self, location: str) -> Optional[str]:
        """맵 파일 경로 반환 (필요시 zip에서 추출)"""
        # location 이름 정규화
        map_name = LOCATION_TO_MAP.get(location, location)
        version = MAP_VERSIONS.get(map_name)
        if not version:
            # 부분 매칭 시도
            for key, val in LOCATION_TO_MAP.items():
                if key in location or location in key:
                    map_name = val
                    version = MAP_VERSIONS.get(map_name)
                    break
        
        if not version:
            return None
        
        # 캐시 확인
        if map_name in self._extracted_gpkg:
            path = self._extracted_gpkg[map_name]
            if os.path.exists(path):
                return path
        
        # 압축 해제된 디렉터리에서 찾기
        if self.maps_root:
            gpkg_path = os.path.join(self.maps_root, map_name, version, 'map.gpkg')
            if os.path.exists(gpkg_path):
                self._extracted_gpkg[map_name] = gpkg_path
                return gpkg_path
        
        # zip에서 추출
        if self.maps_zip_path and os.path.exists(self.maps_zip_path):
            internal_path = f"maps/{map_name}/{version}/map.gpkg"
            try:
                if self._temp_dir is None:
                    self._temp_dir = tempfile.mkdtemp(prefix='nuplan_maps_')
                
                extract_path = os.path.join(self._temp_dir, f"{map_name}.gpkg")
                if not os.path.exists(extract_path):
                    print(f"Extracting map for {map_name}...")
                    with zipfile.ZipFile(self.maps_zip_path, 'r') as zf:
                        with zf.open(internal_path) as src, open(extract_path, 'wb') as dst:
                            shutil.copyfileobj(src, dst)
                    print(f"Map extracted: {extract_path}")
                
                self._extracted_gpkg[map_name] = extract_path
                return extract_path
            except Exception as e:
                print(f"Error extracting map: {e}")
                return None
        
        return None
    
    def _load_layer(self, gpkg_path: str, layer_name: str, location: str):
        """GeoDataFrame 로딩 (캐싱)"""
        cache_key = f"{location}:{layer_name}"
        if cache_key in self._cached_layers:
            return self._cached_layers[cache_key]
        
        try:
            import fiona
            available = fiona.listlayers(gpkg_path)
            if layer_name not in available:
                print(f"[DEBUG] Layer {layer_name} not available. Available layers: {available[:5]}...")
                return None
            
            gdf = gpd.read_file(gpkg_path, layer=layer_name)
            
            # GPKG의 실제 fid(SQLite rowid)를 보존하여 DB 참조 ID와 일치시킴
            # geopandas.read_file()는 GPKG fid를 칼럼으로 포함하지 않으므로
            # SQLite에서 직접 fid를 읽어 칼럼으로 추가
            try:
                import sqlite3 as _sqlite3
                _conn = _sqlite3.connect(gpkg_path)
                fids = [r[0] for r in _conn.execute(f'SELECT fid FROM "{layer_name}"').fetchall()]
                _conn.close()
                if len(fids) == len(gdf):
                    gdf['gpkg_fid'] = fids
                    print(f"[DEBUG] Preserved {len(fids)} fids for {layer_name} (range: {min(fids)}-{max(fids)})")
            except Exception as fid_err:
                print(f"[DEBUG] Could not read fids for {layer_name}: {fid_err}")
            
            # UTM 좌표계(EPSG) 변환하여 ego_pose 로컬 좌표와 스케일 맞추기
            map_name = LOCATION_TO_MAP.get(location, location)
            if map_name not in LOCATION_TO_EPSG:
                for key, val in LOCATION_TO_MAP.items():
                    if key in location or location in key:
                        map_name = val
                        break
            
            epsg = LOCATION_TO_EPSG.get(map_name)
            if epsg is not None and gdf.crs is not None:
                gdf = gdf.to_crs(epsg=epsg)
                print(f"[DEBUG] Successfully transformed {layer_name} to EPSG:{epsg}")
                
            self._cached_layers[cache_key] = gdf
            return gdf
        except Exception as e:
            print(f"Error loading layer {layer_name}: {e}")
            return None

    
    def _gdf_to_list(self, gdf, layer_name: str, origin_x: float, origin_y: float) -> List[Dict]:
        """GeoDataFrame → JSON-serializable list 변환"""
        features = []
        
        for idx, row in gdf.iterrows():
            geom = row.geometry
            if geom is None:
                continue
            
            # gpkg_fid 칼럼이 있으면 GPKG의 실제 fid 사용, 없으면 pandas index
            if 'gpkg_fid' in row.index:
                feature = {'id': int(row['gpkg_fid'])}
            else:
                feature = {'id': int(row.get('fid', idx)) if 'fid' in row.index else idx}
            
            # geometry 타입에 따라 좌표 추출
            geom_type = geom.geom_type
            
            if geom_type == 'LineString':
                coords = [[c[0] - origin_x, c[1] - origin_y] for c in geom.coords]
                feature['polyline'] = coords
            elif geom_type == 'MultiLineString':
                all_coords = []
                for line in geom.geoms:
                    all_coords.extend([[c[0] - origin_x, c[1] - origin_y] for c in line.coords])
                feature['polyline'] = all_coords
            elif geom_type == 'Polygon':
                coords = [[c[0] - origin_x, c[1] - origin_y] for c in geom.exterior.coords]
                feature['polygon'] = coords
            elif geom_type == 'MultiPolygon':
                all_coords = []
                for poly in geom.geoms:
                    all_coords.extend([[c[0] - origin_x, c[1] - origin_y] for c in poly.exterior.coords])
                feature['polygon'] = all_coords
            elif geom_type == 'Point':
                feature['position'] = [geom.x - origin_x, geom.y - origin_y]
            else:
                continue
            
            features.append(feature)
        
        return features
    
    @staticmethod
    def _empty_features() -> Dict[str, List]:
        keys = ['baseline_paths', 'carpark_areas', 'generic_drivable_areas', 
                'lane_connectors', 'intersections', 'boundaries', 'crosswalks', 
                'lanes_polygons', 'lane_group_connectors', 'lane_groups_polygons', 
                'road_segments', 'stop_polygons', 'traffic_lights', 'walkways']
        return {k: [] for k in keys}
    
    def cleanup(self):
        if self._temp_dir and os.path.exists(self._temp_dir):
            shutil.rmtree(self._temp_dir, ignore_errors=True)

    def origin_to_latlon(self, location: str, origin_x: float, origin_y: float) -> Optional[dict]:
        """로컬 UTM origin 좌표를 Leaflet용 EPSG:4326 (Lat, Lon) 및 수렴각(Convergence)으로 변환"""
        map_name = LOCATION_TO_MAP.get(location, location)
        if map_name not in LOCATION_TO_EPSG:
            for key, val in LOCATION_TO_MAP.items():
                if key in location or location in key:
                    map_name = val
                    break
        
        epsg = LOCATION_TO_EPSG.get(map_name)
        if not epsg:
            return None
            
        try:
            from shapely.geometry import Point
            # 1. Lat/Lon 변환
            gdf = gpd.GeoDataFrame([{'geometry': Point(origin_x, origin_y)}], crs=f'EPSG:{epsg}')
            gdf_4326 = gdf.to_crs(epsg=4326)
            pt = gdf_4326.iloc[0].geometry
            
            # 2. Meridian Convergence(수렴각) 계산 (UTM Grid North와 True North 사이의 각도)
            # pyproj.Proj.get_factors()를 사용하여 도 단위의 수렴각을 얻음
            proj = pyproj.Proj(f"epsg:{epsg}")
            factors = proj.get_factors(pt.x, pt.y)
            convergence = factors.meridian_convergence
            
            return {
                "lat": pt.y, 
                "lon": pt.x,
                "meridian_convergence": convergence # 단위: deg
            }
        except Exception as e:
            print(f"Error converting origin to lat/lon: {e}")
            return None
