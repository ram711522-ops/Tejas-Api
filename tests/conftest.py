"""Shared pytest fixtures for consistent authentication credentials across tests."""

import os

import pytest

# Establish consistent test credentials before any test module imports api.main / api.auth.
os.environ.setdefault("API_USERNAME", "tejas_test_user")
os.environ.setdefault("API_PASSWORD", "tejas_test_pass")

TEST_API_USERNAME = os.environ["API_USERNAME"]
TEST_API_PASSWORD = os.environ["API_PASSWORD"]


@pytest.fixture(autouse=True)
def _isolate_test_auth_credentials(monkeypatch):
    """Keep API_USERNAME and API_PASSWORD consistent and isolated per test."""
    monkeypatch.setenv("API_USERNAME", TEST_API_USERNAME)
    monkeypatch.setenv("API_PASSWORD", TEST_API_PASSWORD)


@pytest.fixture()
def auth_credentials() -> tuple[str, str]:
    """Return HTTP Basic credentials synchronized with the active test environment."""
    return (TEST_API_USERNAME, TEST_API_PASSWORD)
