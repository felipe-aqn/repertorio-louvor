import json
import os
import sqlite3
from datetime import datetime, timezone
from functools import wraps
from flask import Flask, Response, g, jsonify, request

app = Flask(__name__)

DB_PATH = os.environ.get("ATRIO_DB_PATH", "atrio.db")
# Defina uma chave forte nas variáveis de ambiente ao subir para a nuvem
ADMIN_KEY = os.environ.get("ATRIO_ADMIN_KEY", "atrio-admin-123")


# --- CORS ---
@app.after_request
def add_cors_headers(response):
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Admin-Key"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
    return response


@app.route("/api/<path:subpath>", methods=["OPTIONS"])
def handle_options(subpath):
    return "", 204


# --- BANCO DE DADOS ---
def get_db():
    if "db" not in g:
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        g.db = conn
    return g.db


@app.teardown_appcontext
def close_db(error):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db():
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    cur.execute("""
        CREATE TABLE IF NOT EXISTS ministers (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            role TEXT DEFAULT '',
            avatar_url TEXT DEFAULT '',
            active INTEGER DEFAULT 1,
            created_at TEXT NOT NULL
        )
    """)

    cur.execute("""
        CREATE TABLE IF NOT EXISTS songs (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            artist TEXT DEFAULT '',
            tone TEXT DEFAULT '',
            song_type TEXT DEFAULT 'Adoração',
            tempo TEXT DEFAULT '',
            link TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            created_at TEXT NOT NULL
        )
    """)

    conn.commit()
    conn.close()


# --- AUTENTICAÇÃO SIMPLES DE ADMIN ---
def require_admin(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        provided_key = request.headers.get("X-Admin-Key", "")
        if provided_key != ADMIN_KEY:
            return jsonify({"error": "Não autorizado. Chave de administrador inválida."}), 401
        return f(*args, **kwargs)
    return decorated


# --- UTILITÁRIOS ---
def flatten_items(data):
    """Achata listas aninhadas [[{...}]] para [{...}] com segurança."""
    result = []
    if isinstance(data, list):
        for item in data:
            if isinstance(item, list):
                result.extend(flatten_items(item))
            elif isinstance(item, dict):
                result.append(item)
    return result


# --- ROTAS DE STATUS ---
@app.route("/api/health", methods=["GET"])
def health():
    return jsonify({
        "status": "ok",
        "timestamp": datetime.now(timezone.utc).isoformat()
    })


# --- ROTAS DE MINISTROS ---
@app.route("/api/ministers", methods=["GET"])
def list_ministers():
    db = get_db()
    rows = db.execute(
        "SELECT * FROM ministers WHERE active = 1 ORDER BY name ASC"
    ).fetchall()
    return jsonify([dict(r) for r in rows])


@app.route("/api/ministers", methods=["POST"])
@require_admin
def create_minister():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"error": "O campo 'name' é obrigatório."}), 400

    now = datetime.now(timezone.utc).isoformat()
    minister_id = (data.get("id") or f"m_{int(datetime.now(timezone.utc).timestamp() * 1000)}").strip()

    item = {
        "id": minister_id,
        "name": name,
        "role": (data.get("role") or "").strip(),
        "avatar_url": (data.get("avatar_url") or data.get("avatar") or "").strip(),
        "active": 1,
        "created_at": now,
    }

    db = get_db()
    db.execute("""
        INSERT OR REPLACE INTO ministers (id, name, role, avatar_url, active, created_at)
        VALUES (:id, :name, :role, :avatar_url, :active, :created_at)
    """, item)
    db.commit()

    return jsonify(item), 201


@app.route("/api/ministers/<minister_id>", methods=["DELETE"])
@require_admin
def delete_minister(minister_id):
    db = get_db()
    db.execute("DELETE FROM ministers WHERE id = ?", (minister_id,))
    db.commit()
    return jsonify({"status": "deleted", "id": minister_id})


# --- ROTAS DE LOUVORES / MÚSICAS ---
@app.route("/api/songs", methods=["GET"])
def list_songs():
    db = get_db()
    # Mais recentes primeiro para aparecerem logo no topo para a equipe
    rows = db.execute(
        "SELECT * FROM songs ORDER BY created_at DESC, title ASC"
    ).fetchall()
    return jsonify([dict(r) for r in rows])


@app.route("/api/songs", methods=["POST"])
@require_admin
def create_song():
    data = request.get_json(silent=True) or {}
    title = (data.get("title") or "").strip()
    if not title:
        return jsonify({"error": "O campo 'title' é obrigatório."}), 400

    now = datetime.now(timezone.utc).isoformat()
    song_id = (data.get("id") or f"s_{int(datetime.now(timezone.utc).timestamp() * 1000)}").strip()

    song = {
        "id": song_id,
        "title": title,
        "artist": (data.get("artist") or "").strip(),
        "tone": (data.get("tone") or data.get("key") or "").strip(),
        "song_type": (data.get("song_type") or data.get("type") or "Adoração").strip(),
        "tempo": (data.get("tempo") or data.get("bpm") or "").strip(),
        "link": (data.get("link") or data.get("url") or "").strip(),
        "notes": (data.get("notes") or "").strip(),
        "created_at": now,
    }

    db = get_db()
    db.execute("""
        INSERT OR REPLACE INTO songs (id, title, artist, tone, song_type, tempo, link, notes, created_at)
        VALUES (:id, :title, :artist, :tone, :song_type, :tempo, :link, :notes, :created_at)
    """, song)
    db.commit()

    return jsonify(song), 201


@app.route("/api/songs/<song_id>", methods=["DELETE"])
@require_admin
def delete_song(song_id):
    db = get_db()
    db.execute("DELETE FROM songs WHERE id = ?", (song_id,))
    db.commit()
    return jsonify({"status": "deleted", "id": song_id})


# --- EXPORTAR E IMPORTAR JSON ---
@app.route("/api/export", methods=["GET"])
def export_json():
    """Exporta ministros e músicas do banco em formato JSON para download."""
    db = get_db()
    ministers = [
        dict(r) for r in db.execute("SELECT * FROM ministers ORDER BY name ASC").fetchall()
    ]
    songs = [
        dict(r) for r in db.execute("SELECT * FROM songs ORDER BY created_at DESC, title ASC").fetchall()
    ]

    payload = {
        "app": "Atrio",
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "ministers": ministers,
        "songs": songs,
    }

    json_str = json.dumps(payload, ensure_ascii=False, indent=2)
    return Response(
        json_str,
        mimetype="application/json",
        headers={
            "Content-Disposition": "attachment; filename=atrio-backup.json"
        },
    )


@app.route("/api/import", methods=["POST"])
@require_admin
def import_json():
    """Importa um arquivo JSON ou payload JSON e grava no banco de dados."""
    raw_data = None

    # 1. Upload via formulário (<input type="file" name="file">)
    if "file" in request.files and request.files["file"].filename:
        try:
            content = request.files["file"].read().decode("utf-8")
            raw_data = json.loads(content)
        except Exception:
            return jsonify({"error": "Arquivo JSON inválido ou mal formatado."}), 400
    else:
        # 2. Envio direto como application/json
        raw_data = request.get_json(silent=True)

    if not isinstance(raw_data, dict):
        return jsonify({"error": "Envie um JSON válido contendo 'ministers' e/ou 'songs'."}), 400

    # Se vier mode="replace", limpa antes de importar; padrão é "merge" (atualiza/adiciona)
    mode = request.args.get("mode", "merge").lower()

    ministers = flatten_items(raw_data.get("ministers", []))
    songs = flatten_items(raw_data.get("songs", []))
    now = datetime.now(timezone.utc).isoformat()

    db = get_db()

    if mode == "replace":
        db.execute("DELETE FROM ministers")
        db.execute("DELETE FROM songs")

    imported_ministers = 0
    imported_songs = 0

    for idx, m in enumerate(ministers):
        name = (m.get("name") or "").strip()
        if not name:
            continue
        m_id = (m.get("id") or f"m_imp_{int(datetime.now(timezone.utc).timestamp() * 1000)}_{idx}").strip()
        db.execute("""
            INSERT OR REPLACE INTO ministers (id, name, role, avatar_url, active, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (
            m_id,
            name,
            (m.get("role") or "").strip(),
            (m.get("avatar_url") or m.get("avatar") or "").strip(),
            1 if m.get("active", 1) else 0,
            (m.get("created_at") or now).strip(),
        ))
        imported_ministers += 1

    for idx, s in enumerate(songs):
        title = (s.get("title") or "").strip()
        if not title:
            continue
        s_id = (s.get("id") or f"s_imp_{int(datetime.now(timezone.utc).timestamp() * 1000)}_{idx}").strip()
        db.execute("""
            INSERT OR REPLACE INTO songs (id, title, artist, tone, song_type, tempo, link, notes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            s_id,
            title,
            (s.get("artist") or "").strip(),
            (s.get("tone") or s.get("key") or "").strip(),
            (s.get("song_type") or s.get("type") or "Adoração").strip(),
            (s.get("tempo") or s.get("bpm") or "").strip(),
            (s.get("link") or s.get("url") or "").strip(),
            (s.get("notes") or "").strip(),
            (s.get("created_at") or now).strip(),
        ))
        imported_songs += 1

    db.commit()

    return jsonify({
        "status": "ok",
        "mode": mode,
        "imported_ministers": imported_ministers,
        "imported_songs": imported_songs,
    }), 200


# Garante que as tabelas existam mesmo ao rodar com gunicorn na nuvem
init_db()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=True)