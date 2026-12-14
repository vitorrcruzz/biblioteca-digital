#!/usr/bin/env python3
"""Backup SQLite do serverbooks. Execute com --install para agendar no Ubuntu."""
import argparse
import fcntl
import getpass
import hashlib
import os
import re
import shutil
from pathlib import Path
import sqlite3
import subprocess
import tarfile
import tempfile
from contextlib import closing
from datetime import datetime, timezone


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def check(ok, message):
    if not ok:
        raise SystemExit(message)


def verify_disk(mount):
    device = output("findmnt", "-nr", "-o", "SOURCE", "-M", str(mount))
    parent = output("lsblk", "-ndo", "PKNAME", device)
    model = output("lsblk", "-ndo", "MODEL", "/dev/" + parent)
    check(model == "SA400S37240G", "SSD inesperado. Backup interrompido.")
    return device


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def snapshot(source, dest):
    files = sorted(source.glob("*.db"))
    check((source / "users.db") in files and any(p.match("books_*.db") for p in files),
          "Conjunto de bancos incompleto.")
    for path in files:
        check(path.is_file() and not path.is_symlink() and path.stat().st_size > 0,
              "Banco ausente ou vazio.")
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            with closing(sqlite3.connect(dest / path.name)) as copy:
                db.backup(copy, pages=256)
    check(files == sorted(source.glob("*.db")), "Lista de bancos mudou. Repita o backup.")
    return files


def backup(source, target):
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        files = snapshot(source, work)
        archive = target / "bancos.tar.gz"
        with tarfile.open(archive, "x:gz") as tar:
            for path in files:
                tar.add(work / path.name, arcname=path.name)
        with tarfile.open(archive, "r:gz") as tar:
            check(tar.getnames() == [f.name for f in files], "Arquivos divergentes.")
            for member in tar:
                restored = work / "teste.db"
                with tar.extractfile(member) as stream:
                    restored.write_bytes(stream.read())
                check(sha(restored) == sha(work / member.name), "Copia divergente.")
                with closing(sqlite3.connect(restored.as_uri() + "?immutable=1", uri=True)) as db:
                    check(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)],
                          "Falha de integridade SQLite.")
                    check(db.execute("PRAGMA foreign_key_check").fetchone() is None,
                          "Falha de referencia SQLite.")
                restored.unlink()
        (target / "SHA256SUMS").write_bytes((sha(archive) + "  bancos.tar.gz\n").encode())
        return len(files)


KEY = Path("/root/.backup-biblioteca-senha")
SCRIPT = Path("/usr/local/sbin/backup-biblioteca")
UNIT = Path("/etc/systemd/system/backup-biblioteca.service")


def weekly_backup(project, target, root=Path("/")):
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        count = backup(project / "server/data", work)
        archive = work / "completo.tar.gz"
        required = ["etc/nginx", "root/.pm2/dump.pm2", "var/lib/tailscale/tailscaled.state",
                    "etc/systemd/system/pm2-root.service", "usr/local/sbin/backup-biblioteca",
                    "etc/systemd/system/backup-biblioteca.service",
                    "etc/systemd/system/backup-biblioteca.timer",
                    "etc/systemd/system/backup-biblioteca-semanal.service",
                    "etc/systemd/system/backup-biblioteca-semanal.timer"]
        for path in ["server/firebase-admin-key.json", "server/index.js", "package.json"]:
            check((project / path).stat().st_size > 0, "Arquivo essencial vazio: " + path)
        with tarfile.open(archive, "x:gz", compresslevel=3) as tar:
            def exclude_live_db(info):
                if re.fullmatch(r"biblioteca-digital/server/data/[^/]+\.db(?:-.*)?", info.name):
                    return None
                return info
            tar.add(project, arcname="biblioteca-digital", filter=exclude_live_db)
            tar.add(work / "bancos.tar.gz", arcname="bancos.tar.gz")
            tar.add(work / "SHA256SUMS", arcname="SHA256SUMS")
            for name in required:
                path = root / name
                check(path.is_dir() or path.stat().st_size > 0, "Arquivo vazio: " + name)
                tar.add(path, arcname=name)
        encrypted = target / "completo.tar.gz.gpg"
        gpg = ["gpg", "--batch", "--no-symkey-cache", "--pinentry-mode", "loopback",
               "--passphrase-file", str(KEY)]
        subprocess.run(gpg + ["--cipher-algo", "AES256", "--output", str(encrypted),
                              "--symmetric", str(archive)], check=True)
        with subprocess.Popen(gpg + ["--decrypt", str(encrypted)], stdout=subprocess.PIPE) as proc:
            digest = hashlib.file_digest(proc.stdout, "sha256").hexdigest()
        check(proc.returncode == 0 and digest == sha(archive), "Falhou a verificacao GPG.")
        (target / "SHA256SUMS").write_bytes((sha(encrypted) + "  completo.tar.gz.gpg\n").encode())
        return count


def prune_daily(directory, weekly=False):
    prefix, filename, keep = ("semanal", "completo.tar.gz.gpg", 8) if weekly else ("diario", "bancos.tar.gz", 14)
    valid = []
    for folder in sorted(directory.iterdir(), reverse=True):
        if not re.fullmatch(prefix + r"-\d{8}-\d{6}-UTC", folder.name):
            continue
        if folder.is_symlink() or not folder.is_dir():
            continue
        archive, checksum = folder / filename, folder / "SHA256SUMS"
        if set(folder.iterdir()) != {archive, checksum}:
            continue
        if any(p.is_symlink() or not p.is_file() for p in (archive, checksum)):
            continue
        if checksum.read_bytes() == (sha(archive) + "  " + filename + "\n").encode():
            valid.append(folder)
    for folder in valid[keep:]:
        (folder / filename).unlink()
        (folder / "SHA256SUMS").unlink()
        folder.rmdir()


def install_timer(mount, weekly=False):
    if weekly:
        match = re.search(r"--daily ([0-9A-Fa-f-]+)$", UNIT.read_text(), re.M)
        check(match, "UUID do backup diario nao encontrado.")
        uuid = match.group(1)
        check(shutil.which("gpg"), "Instale o pacote gpg.")
        if not KEY.exists():
            password = getpass.getpass("Nova senha do backup semanal (minimo 12 caracteres): ")
            check(len(password) >= 12, "A senha precisa de pelo menos 12 caracteres.")
            check(password == getpass.getpass("Repita a senha: "), "As senhas nao coincidem.")
            with KEY.open("x") as key:
                key.write(password + "\n")
        check(KEY.is_file() and KEY.stat().st_size > 1, "Senha ausente.")
        KEY.chmod(0o600)
    else:
        device = verify_disk(mount)
        uuid = output("blkid", "-s", "UUID", "-o", "value", device)
    check(re.fullmatch("[0-9A-Fa-f-]+", uuid), "UUID invalido.")
    script = SCRIPT
    if Path(__file__).resolve() != script:
        subprocess.run(["install", "-m", "700", __file__, str(script)], check=True)
    unit = UNIT.with_name("backup-biblioteca-semanal.service") if weekly else UNIT
    mode = "--weekly" if weekly else "--daily"
    schedule = "Sun *-*-* 04:00:00" if weekly else "*-*-* 03:00:00"
    unit.write_text(f"""[Unit]
Description=Backup dos bancos da Biblioteca Digital
After=local-fs.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 {script} {mode} {uuid}
TimeoutStartSec=90min
""")
    timer = unit.with_suffix(".timer")
    timer.write_text(f"""[Unit]
Description=Backup da Biblioteca Digital ({mode})

[Timer]
OnCalendar={schedule} America/Sao_Paulo
Persistent=true

[Install]
WantedBy=timers.target
""")
    for path in (unit, timer):
        path.chmod(0o644)
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "enable", "--now", timer.name], check=True)


def main():
    parser = argparse.ArgumentParser()
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--install", action="store_true")
    modes.add_argument("--install-weekly", action="store_true")
    modes.add_argument("--weekly", metavar="UUID")
    modes.add_argument("--daily", metavar="UUID")
    args = parser.parse_args()
    check(os.geteuid() == 0, "Execute como root.")
    os.umask(0o077)
    lock = open("/run/backup-biblioteca.lock", "a")
    fcntl.flock(lock, fcntl.LOCK_EX)
    mount = Path("/mnt/backup")
    if args.install or args.install_weekly:
        return install_timer(mount, args.install_weekly)
    uuid = args.daily or args.weekly
    if uuid and not mount.is_mount():
        check(mount.is_dir() and not mount.is_symlink() and not any(mount.iterdir()),
              "Ponto de montagem indisponivel ou ocupado.")
        subprocess.run(["mount", "-o", "ro,umask=077,nosuid,nodev,noexec",
                        "UUID=" + uuid, str(mount)], check=True)
    device = verify_disk(mount)
    if uuid:
        check(output("blkid", "-s", "UUID", "-o", "value", device) == uuid,
              "UUID do SSD divergente.")
    options = output("findmnt", "-nr", "-o", "OPTIONS", "-M", str(mount))
    readonly = "ro" in options.split(",")
    if readonly:
        subprocess.run(["umount", str(mount)], check=True)
    try:
        if readonly:
            subprocess.run(["mount", "-o", "rw,umask=077,nosuid,nodev,noexec", device, str(mount)], check=True)
        check(verify_disk(mount) == device, "Disco alterado.")
        os.chdir(mount)
        prefix = "semanal-" if args.weekly else "diario-" if args.daily else "bancos-"
        name = prefix + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-UTC")
        pending = Path(name + ".parcial")
        pending.mkdir()
        project = Path("/home/books/biblioteca-digital")
        count = weekly_backup(project, pending) if args.weekly else backup(project / "server/data", pending)
        os.sync()
        pending.rename(name)
        os.sync()
        if uuid:
            prune_daily(Path("."), bool(args.weekly))
        print(f"OK: {count} bancos verificados em {mount / name}")
    finally:
        os.chdir("/")
        if readonly:
            if mount.is_mount():
                subprocess.run(["umount", str(mount)], check=True)
            subprocess.run(["mount", "-o", "ro,umask=077,nosuid,nodev,noexec", device, str(mount)], check=True)


if __name__ == "__main__":
    main()
