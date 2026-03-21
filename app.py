"""
nuPlan Dataset 웹 시각화 서버
Flask 기반 웹 서버로 데이터를 제공하고 시각화 UI를 호스팅합니다.
"""

import os
import argparse
from flask import Flask, render_template, jsonify, request
from data_loader import NuPlanDataLoader, NuPlanDBManager
from map_loader import NuPlanMapLoader

app = Flask(__name__)

def _serialize(obj):
    if isinstance(obj, bytes):
        return obj.hex()
    elif isinstance(obj, dict):
        return {k: _serialize(v) for k, v in obj.items()}
    elif isinstance(obj, list):
        return [_serialize(v) for v in obj]
    return obj

def _parse_token(token_str):
    try:
        return bytes.fromhex(token_str)
    except (ValueError, TypeError):
        return token_str

# 전역 상태
db_manager = None
map_loader = None
current_loader = None       # NuPlanDataLoader
current_zip_path = None
current_db_name = None
current_scene_data = None   # 현재 로드된 scene 데이터 (origin 캐시용)

# 기본 경로 설정
DATASET_ROOT = r"I:\nuPlan_Data\nuPlan_v1.1"
MAPS_ZIP_PATH = os.path.join(DATASET_ROOT, "nuplan-maps-v1.0.zip")


def init_managers():
    global db_manager, map_loader
    db_manager = NuPlanDBManager(DATASET_ROOT)
    map_loader = NuPlanMapLoader(maps_zip_path=MAPS_ZIP_PATH)


# ===== 페이지 라우트 =====

@app.route('/')
def index():
    """메인 페이지"""
    return render_template('index.html')


# ===== API 엔드포인트 =====

@app.route('/api/datasets')
def get_datasets():
    """사용 가능한 데이터셋 zip 목록"""
    try:
        zips = db_manager.get_available_zips()
        return jsonify({'success': True, 'datasets': zips})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/dataset/<path:zip_name>/files')
def get_dataset_files(zip_name):
    """zip 내 .db 파일 목록"""
    try:
        zip_path = os.path.join(DATASET_ROOT, zip_name + '.zip')
        if not os.path.exists(zip_path):
            return jsonify({'success': False, 'error': f'Zip not found: {zip_name}'}), 404
        
        files = db_manager.get_db_files_in_zip(zip_path)
        
        # 페이지네이션
        offset = int(request.args.get('offset', 0))
        limit = 100
        total = len(files)
        paginated = files[offset:offset + limit]
        
        return jsonify({
            'success': True,
            'files': paginated,
            'total_count': total,
            'offset': offset,
            'has_more': (offset + limit) < total,
        })
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/load', methods=['POST'])
def load_db():
    """DB 파일 로드 → scene 목록 반환"""
    global current_loader, current_zip_path, current_db_name
    
    try:
        data = request.get_json()
        zip_name = data.get('zip_name')
        internal_path = data.get('internal_path')
        
        if not zip_name or not internal_path:
            return jsonify({'success': False, 'error': 'zip_name and internal_path required'}), 400
        
        zip_path = os.path.join(DATASET_ROOT, zip_name + '.zip')
        if not os.path.exists(zip_path):
            return jsonify({'success': False, 'error': f'Zip not found'}), 404
        
        # 같은 DB면 재로드 생삭
        db_name = os.path.basename(internal_path)
        if current_loader and current_zip_path == zip_path and current_db_name == db_name:
            scenes = current_loader.get_scene_list()
            return jsonify({'success': True, 'scenes': scenes, 'db_name': db_name})
        
        # DB 추출 및 로드
        db_path = db_manager.extract_db(zip_path, internal_path)
        
        if current_loader:
            current_loader.close()
        
        current_loader = NuPlanDataLoader(db_path)
        current_zip_path = zip_path
        current_db_name = db_name
        
        scenes = current_loader.get_scene_list()
        log_info = current_loader.get_log_info()
        
        return jsonify(_serialize({
            'success': True,
            'scenes': scenes,
            'db_name': db_name,
            'log_info': log_info,
        }))
    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/scene/<scene_token>')
def get_scene(scene_token):
    """scene 데이터 로드 (1단계: 메타 + ego궤적 + 맵)"""
    global current_scene_data
    
    try:
        if not current_loader:
            return jsonify({'success': False, 'error': 'No DB loaded'}), 400
        
        scene_token_b = _parse_token(scene_token)
        scene_data = current_loader.get_scene_data(scene_token_b)
        if not scene_data:
            return jsonify({'success': False, 'error': 'Scene not found'}), 404
        
        current_scene_data = scene_data
        
        # 맵 피처 로딩
        location = scene_data['scene']['location']
        origin = scene_data['origin']
        
        # ego의 첫 위치(글로벌)를 중심으로 맵 로딩
        map_features = map_loader.get_map_features(
            location=location,
            center_x=origin['x'],
            center_y=origin['y'],
            radius=300,
            origin_x=origin['x'],
            origin_y=origin['y'],
        )
        
        # Origin(EPSG:4326 Lat/Lon) 변환
        origin_ll = map_loader.origin_to_latlon(location, origin['x'], origin['y'])
        if origin_ll:
            scene_data['origin']['lat'] = origin_ll['lat']
            scene_data['origin']['lon'] = origin_ll['lon']
            scene_data['origin']['meridian_convergence'] = origin_ll.get('meridian_convergence', 0)
            print(f"[DEBUG] Scene Origin: ({origin_ll['lat']}, {origin_ll['lon']}), Convergence: {origin_ll.get('meridian_convergence', 0)} deg")
        else:
            print(f"[DEBUG] Scene Origin conversion failed for location: {location}")
        
        scene_data['map_features'] = map_features
        
        return jsonify({'success': True, 'data': _serialize(scene_data)})
    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/frames/<scene_token>')
def get_frames(scene_token):
    """scene의 프레임 데이터 배치 로딩 (2단계)"""
    try:
        if not current_loader:
            return jsonify({'success': False, 'error': 'No DB loaded'}), 400
        
        start = int(request.args.get('start', 0))
        count = int(request.args.get('count', 50))
        
        scene_token_b = _parse_token(scene_token)
        
        # origin 좌표 가져오기
        origin_x = 0
        origin_y = 0
        if current_scene_data and current_scene_data['scene']['token'] == scene_token_b:
            origin_x = current_scene_data['origin']['x']
            origin_y = current_scene_data['origin']['y']
        
        frames = current_loader.get_batch_frames(
            scene_token_b, start, count, origin_x, origin_y
        )
        
        return jsonify(_serialize({
            'success': True,
            'frames': frames,
            'start': start,
            'count': len(frames),
        }))
    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/api/all-frames/<scene_token>')
def get_all_frames(scene_token):
    """scene의 모든 프레임 데이터 한 번에 반환"""
    try:
        if not current_loader:
            return jsonify({'success': False, 'error': 'No DB loaded'}), 400
        
        scene_token_b = _parse_token(scene_token)
        origin_x = 0
        origin_y = 0
        if current_scene_data and current_scene_data['scene']['token'] == scene_token_b:
            origin_x = current_scene_data['origin']['x']
            origin_y = current_scene_data['origin']['y']
        
        frames = current_loader.get_all_frames_data(scene_token_b, origin_x, origin_y)
        
        return jsonify(_serialize({
            'success': True,
            'frames': frames,
            'total': len(frames),
        }))
    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({'success': False, 'error': str(e)}), 500


@app.route('/api/health')
def health():
    """서버 상태"""
    return jsonify(_serialize({
        'status': 'ok',
        'dataset_root': DATASET_ROOT,
        'current_db': current_db_name,
        'scene_loaded': current_scene_data['scene']['token'] if current_scene_data else None,
    }))


# ===== 메인 =====

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='nuPlan Dataset 웹 시각화 서버')
    parser.add_argument('--port', type=int, default=5000, help='포트 번호')
    parser.add_argument('--host', type=str, default='127.0.0.1', help='호스트')
    parser.add_argument('--dataset-root', type=str, default=DATASET_ROOT, help='데이터셋 루트 경로')
    args = parser.parse_args()
    
    DATASET_ROOT = args.dataset_root
    MAPS_ZIP_PATH = os.path.join(DATASET_ROOT, "nuplan-maps-v1.0.zip")

    print("=" * 60)
    print("🚗 nuPlan Dataset Visualizer")
    print("=" * 60)
    print(f"데이터셋 경로: {DATASET_ROOT}")
    print(f"맵 zip: {MAPS_ZIP_PATH}")
    print()
    
    init_managers()
    
    print(f"브라우저에서 http://{args.host}:{args.port} 으로 접속하세요.\n")
    app.run(debug=True, host=args.host, port=args.port)
