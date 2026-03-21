"""
nuPlan Dataset Data Loader
SQLite .db 파일에서 시각화에 필요한 데이터를 프레임 기반으로 추출합니다.
"""

import os
import sqlite3
import zipfile
import tempfile
import shutil
import math
from typing import Dict, List, Any, Optional, Tuple


class NuPlanDataLoader:
    """nuPlan SQLite DB 기반 데이터 로더 (프레임 기반)"""
    
    def __init__(self, db_path: str):
        """
        Args:
            db_path: .db 파일 경로 (또는 zip 내부 경로)
        """
        self.db_path = db_path
        self._conn = None
        self._connect()
    
    def _connect(self):
        """SQLite DB 연결"""
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
    
    def close(self):
        if self._conn:
            self._conn.close()
    
    def get_log_info(self) -> Dict[str, Any]:
        """로그 메타 정보 반환"""
        cursor = self._conn.execute(
            "SELECT token, vehicle_name, date, timestamp, logfile, location, map_version FROM log LIMIT 1"
        )
        row = cursor.fetchone()
        if row:
            return dict(row)
        return {}
    
    def get_scene_list(self) -> List[Dict[str, Any]]:
        """scene 목록 반환"""
        cursor = self._conn.execute("""
            SELECT s.token, s.name, s.goal_ego_pose_token, s.roadblock_ids,
                   l.location, l.vehicle_name, l.date, l.map_version,
                   (SELECT COUNT(*) FROM lidar_pc lp WHERE lp.scene_token = s.token) as frame_count
            FROM scene s
            JOIN log l ON s.log_token = l.token
            ORDER BY s.name
        """)
        scenes = []
        for row in cursor:
            # 시나리오 태그 조회
            tag_cursor = self._conn.execute("""
                SELECT DISTINCT st.type 
                FROM scenario_tag st
                JOIN lidar_pc lp ON st.lidar_pc_token = lp.token
                WHERE lp.scene_token = ?
            """, (row['token'],))
            tags = [t['type'] for t in tag_cursor]
            
            scenes.append({
                'token': row['token'],
                'name': row['name'],
                'location': row['location'],
                'vehicle_name': row['vehicle_name'],
                'date': row['date'],
                'map_version': row['map_version'],
                'frame_count': row['frame_count'],
                'scenario_tags': tags
            })
        return scenes
    
    def get_scene_data(self, scene_token: str) -> Optional[Dict[str, Any]]:
        """
        scene의 전체 정적/반정적 데이터 반환 (1단계 로딩)
        - 메타 정보, ego 전체 궤적, 프레임 타임라인
        """
        # Scene 메타 정보
        cursor = self._conn.execute("""
            SELECT s.token, s.name, s.goal_ego_pose_token, s.roadblock_ids,
                   l.location, l.vehicle_name, l.date, l.map_version
            FROM scene s
            JOIN log l ON s.log_token = l.token
            WHERE s.token = ?
        """, (scene_token,))
        scene_row = cursor.fetchone()
        if not scene_row:
            return None
        
        # 프레임 타임라인 (lidar_pc)
        frames = self._get_frame_timeline(scene_token)
        if not frames:
            return None
        
        # 원점 좌표 (첫 ego_pose)
        first_ego = self._get_ego_pose(frames[0]['ego_pose_token'])
        origin_x = first_ego['x'] if first_ego else 0
        origin_y = first_ego['y'] if first_ego else 0
        first_timestamp = frames[0]['timestamp']
        
        # Ego 전체 궤적
        ego_trajectory = []
        for fr in frames:
            ep = self._get_ego_pose(fr['ego_pose_token'])
            if ep:
                heading = self._quat_to_yaw(ep['qw'], ep['qx'], ep['qy'], ep['qz'])
                speed = math.sqrt(ep['vx']**2 + ep['vy']**2)
                ego_trajectory.append({
                    't': (fr['timestamp'] - first_timestamp) / 1e6,
                    'x': ep['x'] - origin_x,
                    'y': ep['y'] - origin_y,
                    'heading': heading,
                    'speed': speed,
                    'vx': ep['vx'],
                    'vy': ep['vy'],
                    'ax': ep.get('acceleration_x', 0),
                    'ay': ep.get('acceleration_y', 0),
                })
        
        # Goal pose
        goal_pose = None
        if scene_row['goal_ego_pose_token']:
            gp = self._get_ego_pose(scene_row['goal_ego_pose_token'])
            if gp:
                goal_pose = {
                    'x': gp['x'] - origin_x,
                    'y': gp['y'] - origin_y,
                    'heading': self._quat_to_yaw(gp['qw'], gp['qx'], gp['qy'], gp['qz']),
                }
        
        # 시나리오 태그 (프레임별)
        tag_cursor = self._conn.execute("""
            SELECT st.type, st.lidar_pc_token
            FROM scenario_tag st
            JOIN lidar_pc lp ON st.lidar_pc_token = lp.token
            WHERE lp.scene_token = ?
        """, (scene_token,))
        
        tags_by_frame = {}
        for row in tag_cursor:
            token_hex = row['lidar_pc_token'].hex()
            if token_hex not in tags_by_frame:
                tags_by_frame[token_hex] = []
            if row['type'] not in tags_by_frame[token_hex]:
                tags_by_frame[token_hex].append(row['type'])
        
        # 씬 전체 메타를 위한 해시셋
        all_scene_tags = list(set([t for tags in tags_by_frame.values() for t in tags]))
        
        # 타임라인 정보
        timeline = []
        for fr in frames:
            token_hex = fr['token'].hex()
            timeline.append({
                'token': fr['token'],
                'timestamp_s': (fr['timestamp'] - first_timestamp) / 1e6,
                'tags': tags_by_frame.get(token_hex, [])
            })
        
        return {
            'scene': {
                'token': scene_row['token'],
                'name': scene_row['name'],
                'location': scene_row['location'],
                'vehicle_name': scene_row['vehicle_name'],
                'date': scene_row['date'],
                'map_version': scene_row['map_version'],
                'scenario_tags': all_scene_tags,
                'goal_pose': goal_pose,
                'roadblock_ids': scene_row['roadblock_ids'].split(',') if scene_row['roadblock_ids'] else [],
            },
            'origin': {
                'x': origin_x, 
                'y': origin_y,
            },
            'timeline': {
                'frame_count': len(frames),
                'duration_s': (frames[-1]['timestamp'] - first_timestamp) / 1e6 if len(frames) > 1 else 0,
                'interval_s': 0.05,
                'frames': timeline,
            },
            'ego_trajectory': ego_trajectory,
        }
    
    def get_frame_data(self, lidar_pc_token: str, origin_x: float = 0, origin_y: float = 0) -> Dict[str, Any]:
        """
        특정 프레임(lidar_pc)의 동적 데이터 반환 (2단계 로딩)
        - 해당 시점의 lidar_box, traffic_light_status
        """
        # Boxes
        cursor = self._conn.execute("""
            SELECT lb.token, lb.x, lb.y, lb.z, lb.width, lb.length, lb.height, 
                   lb.yaw, lb.vx, lb.vy, lb.vz, lb.confidence,
                   lb.track_token,
                   c.name as category
            FROM lidar_box lb
            JOIN track t ON lb.track_token = t.token
            JOIN category c ON t.category_token = c.token
            WHERE lb.lidar_pc_token = ?
        """, (lidar_pc_token,))
        
        boxes = []
        for row in cursor:
            boxes.append({
                'track_token': row['track_token'],
                'category': row['category'],
                'x': row['x'] - origin_x,
                'y': row['y'] - origin_y,
                'z': row['z'],
                'length': row['length'],
                'width': row['width'],
                'height': row['height'],
                'yaw': row['yaw'],
                'vx': row['vx'],
                'vy': row['vy'],
                'confidence': row['confidence'],
            })
        
        # Traffic lights
        tl_cursor = self._conn.execute("""
            SELECT lane_connector_id, status
            FROM traffic_light_status
            WHERE lidar_pc_token = ?
        """, (lidar_pc_token,))
        
        traffic_lights = []
        for row in tl_cursor:
            traffic_lights.append({
                'lane_connector_id': row['lane_connector_id'],
                'status': row['status'],
            })
        
        return {
            'frame_token': lidar_pc_token,
            'boxes': boxes,
            'traffic_lights': traffic_lights,
        }
    
    def get_batch_frames(self, scene_token: str, start: int = 0, count: int = 50,
                          origin_x: float = 0, origin_y: float = 0) -> List[Dict]:
        """여러 프레임 데이터를 배치로 반환"""
        frames = self._get_frame_timeline(scene_token)
        batch = frames[start:start + count]
        
        result = []
        for fr in batch:
            frame_data = self.get_frame_data(fr['token'], origin_x, origin_y)
            frame_data['timestamp_s'] = fr.get('rel_time', 0)
            result.append(frame_data)
        
        return result
    
    def get_all_frames_data(self, scene_token: str, origin_x: float = 0, origin_y: float = 0) -> List[Dict]:
        """scene의 모든 프레임 데이터를 한 번에 반환"""
        frames = self._get_frame_timeline(scene_token)
        if not frames:
            return []
        
        first_ts = frames[0]['timestamp']
        result = []
        for fr in frames:
            frame_data = self.get_frame_data(fr['token'], origin_x, origin_y)
            frame_data['timestamp_s'] = (fr['timestamp'] - first_ts) / 1e6
            result.append(frame_data)
        
        return result
    
    # ========== Private Methods ==========
    
    def _get_frame_timeline(self, scene_token: str) -> List[Dict]:
        """scene 내 lidar_pc 타임라인"""
        cursor = self._conn.execute("""
            SELECT token, timestamp, ego_pose_token
            FROM lidar_pc
            WHERE scene_token = ?
            ORDER BY timestamp
        """, (scene_token,))
        return [dict(row) for row in cursor]
    
    def _get_ego_pose(self, ego_pose_token: str) -> Optional[Dict]:
        """ego_pose 조회"""
        cursor = self._conn.execute("""
            SELECT x, y, z, qw, qx, qy, qz, vx, vy, vz,
                   acceleration_x, acceleration_y, acceleration_z
            FROM ego_pose
            WHERE token = ?
        """, (ego_pose_token,))
        row = cursor.fetchone()
        return dict(row) if row else None
    
    @staticmethod
    def _quat_to_yaw(qw, qx, qy, qz) -> float:
        """쿼터니언 → yaw (heading) 변환"""
        siny_cosp = 2.0 * (qw * qz + qx * qy)
        cosy_cosp = 1.0 - 2.0 * (qy * qy + qz * qz)
        return math.atan2(siny_cosp, cosy_cosp)


class NuPlanDBManager:
    """zip 내 .db 파일 관리자"""
    
    def __init__(self, dataset_root: str):
        self.dataset_root = dataset_root
        self._temp_dir = None
        self._extracted_dbs = {}  # {db_name: extracted_path}
    
    def get_available_zips(self) -> List[Dict[str, Any]]:
        """사용 가능한 데이터셋 zip 파일 목록"""
        zips = []
        if os.path.exists(self.dataset_root):
            for f in sorted(os.listdir(self.dataset_root)):
                if f.endswith('.zip') and 'nuplan-v1.1' in f and 'maps' not in f:
                    path = os.path.join(self.dataset_root, f)
                    size_gb = os.path.getsize(path) / (1024**3)
                    zips.append({
                        'name': f.replace('.zip', ''),
                        'path': path,
                        'size_gb': round(size_gb, 1),
                    })
        return zips
    
    def get_db_files_in_zip(self, zip_path: str) -> List[Dict[str, Any]]:
        """zip 내 .db 파일 목록"""
        files = []
        try:
            with zipfile.ZipFile(zip_path, 'r') as zf:
                for info in zf.infolist():
                    if info.filename.endswith('.db') and not info.is_dir():
                        name = os.path.basename(info.filename)
                        size_mb = info.file_size / (1024**2)
                        files.append({
                            'name': name,
                            'internal_path': info.filename,
                            'size_mb': round(size_mb, 1),
                        })
        except Exception as e:
            print(f"Error reading zip {zip_path}: {e}")
        return sorted(files, key=lambda x: x['name'])
    
    def extract_db(self, zip_path: str, internal_path: str) -> str:
        """zip에서 .db 파일 추출하여 임시 경로 반환"""
        cache_key = f"{zip_path}:{internal_path}"
        if cache_key in self._extracted_dbs:
            path = self._extracted_dbs[cache_key]
            if os.path.exists(path):
                return path
        
        if self._temp_dir is None:
            self._temp_dir = tempfile.mkdtemp(prefix='nuplan_viz_')
        
        db_name = os.path.basename(internal_path)
        extract_path = os.path.join(self._temp_dir, db_name)
        
        print(f"Extracting {db_name} from zip...")
        with zipfile.ZipFile(zip_path, 'r') as zf:
            with zf.open(internal_path) as src, open(extract_path, 'wb') as dst:
                shutil.copyfileobj(src, dst)
        
        self._extracted_dbs[cache_key] = extract_path
        print(f"Extracted to: {extract_path}")
        return extract_path
    
    def cleanup(self):
        """임시 파일 정리"""
        if self._temp_dir and os.path.exists(self._temp_dir):
            shutil.rmtree(self._temp_dir, ignore_errors=True)


# 테스트용 코드
if __name__ == '__main__':
    dataset_root = r"I:\nuPlan_Data\nuPlan_v1.1"
    
    manager = NuPlanDBManager(dataset_root)
    zips = manager.get_available_zips()
    print(f"Available zips: {len(zips)}")
    for z in zips[:3]:
        print(f"  {z['name']} ({z['size_gb']} GB)")
    
    if zips:
        # mini zip의 db 파일 목록
        mini_zip = next((z for z in zips if 'mini' in z['name']), zips[0])
        db_files = manager.get_db_files_in_zip(mini_zip['path'])
        print(f"\nDB files in {mini_zip['name']}: {len(db_files)}")
        
        if db_files:
            # 첫 번째 DB 추출 및 로드
            db_path = manager.extract_db(mini_zip['path'], db_files[0]['internal_path'])
            loader = NuPlanDataLoader(db_path)
            
            log_info = loader.get_log_info()
            print(f"\nLog: {log_info}")
            
            scenes = loader.get_scene_list()
            print(f"Scenes: {len(scenes)}")
            if scenes:
                print(f"First scene: {scenes[0]['name']}, {scenes[0]['frame_count']} frames, tags: {scenes[0]['scenario_tags']}")
                
                scene_data = loader.get_scene_data(scenes[0]['token'])
                print(f"Ego trajectory points: {len(scene_data['ego_trajectory'])}")
                print(f"Duration: {scene_data['timeline']['duration_s']:.1f}s")
                
                # 첫 프레임 데이터
                first_frame_token = scene_data['timeline']['frames'][0]['token']
                frame_data = loader.get_frame_data(
                    first_frame_token,
                    scene_data['origin']['x'],
                    scene_data['origin']['y']
                )
                print(f"First frame boxes: {len(frame_data['boxes'])}")
                categories = set(b['category'] for b in frame_data['boxes'])
                print(f"Categories: {categories}")
            
            loader.close()
        
        manager.cleanup()
