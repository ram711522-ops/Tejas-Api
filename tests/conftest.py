"""Shared pytest fixtures for consistent auth and rate-limit isolation across tests."""

import os

import pytest

from api.rate_limit import reset_rate_limiters

# Establish consistent test credentials before any test module imports api.main / api.auth.
os.environ.setdefault("API_USERNAME", "tejas_test_user")
os.environ.setdefault("API_PASSWORD", "tejas_test_pass")

TEST_API_USERNAME = os.environ["API_USERNAME"]
TEST_API_PASSWORD = os.environ["API_PASSWORD"]


@pytest.fixture(autouse=True)
def _isolate_test_auth_credentials(monkeypatch):
    """Default to private auth mode with clean rate limiters unless a test enables public mode."""
    monkeypatch.setenv("API_USERNAME", TEST_API_USERNAME)
    monkeypatch.setenv("API_PASSWORD", TEST_API_PASSWORD)
    monkeypatch.setenv("PUBLIC_DEMO_MODE", "false")
    reset_rate_limiters()
    yield
    reset_rate_limiters()


@pytest.fixture()
def auth_credentials() -> tuple[str, str]:
    """Return HTTP Basic credentials synchronized with the active test environment."""
    return (TEST_API_USERNAME, TEST_API_PASSWORD)
