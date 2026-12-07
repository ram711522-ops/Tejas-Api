"""
MySQL database connection infrastructure for TEJAS plant management.

Supports strict database isolation between private/local mode (DB_*) and
unauthenticated public demo mode (PUBLIC_DEMO_MODE=true -> PUBLIC_DB_*).
Never silently falls back to the private database when public demo mode is on.
"""

import os
from collections.abc import Generator
from functools import lru_cache
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import create_engine, text
from sqlalchemy.engine import URL, Engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker


PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(PROJECT_ROOT / ".env")


class Base(DeclarativeBase):
    """All database table classes inherit from this."""


def _is_public_demo_mode() -> bool:
    return os.getenv("PUBLIC_DEMO_MODE", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def _get_required_setting(name: str, *, public_mode: bool = False) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        if public_mode:
            raise RuntimeError(
                f"Missing public demo database setting: {name}. "
                "When PUBLIC_DEMO_MODE=true, set PUBLIC_DB_NAME, PUBLIC_DB_USER, "
                "and PUBLIC_DB_PASSWORD (TEJAS never falls back to DB_NAME/DB_USER/DB_PASSWORD)."
            )
        raise RuntimeError(
            f"Missing database setting: {name}. "
            "Set it in your .env file (see .env.example)."
        )
    return value


def _resolve_database_settings() -> tuple[bool, str, int, str, str, str]:
    public_mode = _is_public_demo_mode()
    if public_mode:
        host = os.getenv("PUBLIC_DB_HOST", "localhost").strip() or "localhost"
        port_text = os.getenv("PUBLIC_DB_PORT", "3306").strip() or "3306"
        try:
            port = int(port_text)
        except ValueError:
            raise RuntimeError("PUBLIC_DB_PORT must be a whole number, e.g. 3306.") from None

        user = _get_required_setting("PUBLIC_DB_USER", public_mode=True)
        password = _get_required_setting("PUBLIC_DB_PASSWORD", public_mode=True)
        name = _get_required_setting("PUBLIC_DB_NAME", public_mode=True)

        private_name = os.getenv("DB_NAME", "").strip()
        private_user = os.getenv("DB_USER", "").strip()
        if private_name and name.lower() == private_name.lower():
            raise RuntimeError(
                "PUBLIC_DB_NAME must point to a separate public demo database "
                "(e.g. tejas_public_demo), never the private DB_NAME."
            )
        if private_user and user.lower() == private_user.lower():
            raise RuntimeError(
                "PUBLIC_DB_USER must use separate least-privilege credentials, "
                "never the private DB_USER."
            )
        return (True, host, port, user, password, name)

    host = os.getenv("DB_HOST", "localhost").strip() or "localhost"
    port_text = os.getenv("DB_PORT", "3306").strip() or "3306"
    try:
        port = int(port_text)
    except ValueError:
        raise RuntimeError("DB_PORT must be a whole number, e.g. 3306.") from None

    user = _get_required_setting("DB_USER")
    password = _get_required_setting("DB_PASSWORD")
    name = _get_required_setting("DB_NAME")
    return (False, host, port, user, password, name)


def _build_database_url() -> URL:
    _public_mode, host, port, user, password, name = _resolve_database_settings()
    return URL.create(
        drivername="mysql+pymysql",
        username=user,
        password=password,
        host=host,
        port=port,
        database=name,
        query={"charset": "utf8mb4"},
    )


@lru_cache(maxsize=4)
def _get_cached_engine(
    public_mode: bool,
    host: str,
    port: int,
    user: str,
    password: str,
    name: str,
) -> Engine:
    url = URL.create(
        drivername="mysql+pymysql",
        username=user,
        password=password,
        host=host,
        port=port,
        database=name,
        query={"charset": "utf8mb4"},
    )
    connect_args = {"connect_timeout": 10}

    if public_mode and os.getenv("PUBLIC_DB_SSL_VERIFY", "").lower() == "true":
         connect_args.update({
        "ssl_verify_cert": True,
        "ssl_verify_identity": True,
    })

    return create_engine(
        url,
        echo=False,
        hide_parameters=True,
        pool_pre_ping=True,
        pool_recycle=280,
        connect_args=connect_args,
)


def get_engine() -> Engine:
    settings = _resolve_database_settings()
    return _get_cached_engine(*settings)


@lru_cache(maxsize=4)
def _get_cached_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(
        bind=engine,
        autoflush=False,
        expire_on_commit=False,
    )


def get_session_factory() -> sessionmaker[Session]:
    return _get_cached_session_factory(get_engine())


def get_db() -> Generator[Session, None, None]:
    session = get_session_factory()()
    try:
        yield session
    finally:
        session.close()


_MYSQL_HINTS = {
    1045: "Access denied: check database user and password.",
    1049: "Unknown database: check database name (does the schema exist?).",
    1044: "This user has no permission on this database.",
    2003: "Cannot reach MySQL: check DB host and port, and that MySQL is running.",
    2005: "Unknown host: check DB host.",
}


def check_database_connection() -> dict:
    """
    Opens a connection and runs "SELECT 1".
    Returns {"connected": True/False, "message": "..."}.
    Never exposes passwords or connection URLs.
    """
    try:
        with get_engine().connect() as connection:
            connection.execute(text("SELECT 1"))
        return {"connected": True, "message": "Database connection successful."}

    except RuntimeError as error:
        return {"connected": False, "message": str(error)}

    except SQLAlchemyError as error:
        code = None
        original = getattr(error, "orig", None)
        if original is not None and original.args and isinstance(original.args[0], int):
            code = original.args[0]
        hint = _MYSQL_HINTS.get(code, "Check your database settings and that MySQL is running.")
        suffix = f" (MySQL error code {code})" if code is not None else ""
        return {
            "connected": False,
            "message": f"Database connection failed: {hint}{suffix}",
        }

    except ModuleNotFoundError as error:
        return {
            "connected": False,
            "message": f"A required Python package is missing: {error.name}.",
        }


if __name__ == "__main__":
    result = check_database_connection()
    print(result["message"])
