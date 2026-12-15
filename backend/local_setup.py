import argparse
import os
import secrets
from pathlib import Path

from .config import ROOT, SECRET_KEYS, read_env
from .providers import MODELS, SCOPE


def configure(donor=None, secret_file=None):
    target = ROOT / ".env"
    current = read_env(target)
    values = {**read_env(ROOT / ".env.example"), **current}
    private_path = secret_file or current.get('THUNDERCAT_SECRET_FILE')
    private_path = Path(private_path).expanduser().resolve() if private_path else None
    if not private_path or private_path.is_relative_to(ROOT) or any(part.lower().startswith("onedrive") for part in private_path.parts):
        raise SystemExit('Use --secret-file outside the project and synced folders.')
    if private_path:
        values.update({k: v for k, v in read_env(private_path).items() if k in SECRET_KEYS})
    if not values.get("THUNDERCAT_SHEETS_SECRET"):
        values["THUNDERCAT_SHEETS_SECRET"] = secrets.token_urlsafe(42)
    imported = False
    if donor:
        origin = read_env(donor)
        eligible = (origin.get("GIGACHAT_ENABLE_FREE_REQUESTS", "").lower() == "true" and
                    origin.get("GIGACHAT_SCOPE") == SCOPE and origin.get("GIGACHAT_MODEL") in MODELS and
                    bool(origin.get("GIGACHAT_AUTH_KEY")))
        if eligible and not values.get("GIGACHAT_AUTH_KEY"):
            for key in ("GIGACHAT_AUTH_KEY", "GIGACHAT_SCOPE", "GIGACHAT_MODEL"):
                values[key] = origin[key]
            if ca := origin.get("GIGACHAT_CA_BUNDLE"):
                candidate = Path(ca)
                if not candidate.is_absolute():
                    candidate = donor.parent / candidate
                if candidate.is_file():
                    values["GIGACHAT_CA_BUNDLE"] = str(candidate.resolve())
            imported = True
    if private_path:
        private_path.parent.mkdir(parents=True, exist_ok=True)
        # Limit creation permissions on POSIX. Windows uses the profile directory ACL.
        fd = os.open(private_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8', newline='\n') as f:
            for key in SECRET_KEYS:
                f.write(f'{key}={values.pop(key, "")}\n')
        values['THUNDERCAT_SECRET_FILE'] = str(private_path)
    with target.open("w", encoding="utf-8", newline="\n") as f:
        for key, value in values.items():
            f.write(f"{key}={value}\n")
    return imported


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--import-gigachat", type=Path)
    parser.add_argument('--secret-file', type=Path)
    args = parser.parse_args()
    print('Local configuration prepared. Eligible donor credentials imported:', configure(args.import_gigachat, args.secret_file))

