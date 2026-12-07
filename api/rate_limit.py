"""Lightweight in-memory sliding-window rate limiters for public demo safety."""

from __future__ import annotations

from collections import defaultdict, deque
import os
import threading
import time

from fastapi import HTTPException, Request, status

from api.auth import is_public_demo_mode


class SlidingWindowRateLimiter:
    """Thread-safe per-IP sliding-window rate limiter using monotonic timestamps."""

    def __init__(self, env_var: str, default_limit: int, window_seconds: int = 60):
        self.env_var = env_var
        self.default_limit = default_limit
        self.window_seconds = window_seconds
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def _limit(self) -> int:
        raw = os.getenv(self.env_var, "").strip()
        if not raw:
            return self.default_limit
        try:
            val = int(raw)
            return max(1, val)
        except ValueError:
            return self.default_limit

    def check(self, request: Request) -> None:
        if not is_public_demo_mode():
            return

        client_ip = request.client.host if request.client and request.client.host else "unknown"
        now = time.monotonic()
        cutoff = now - self.window_seconds
        limit = self._limit()

        with self._lock:
            bucket = self._hits[client_ip]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= limit:
                retry_after = max(1, int(self.window_seconds - (now - bucket[0])) + 1)
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many requests in public demo mode. Please wait a moment and try again.",
                    headers={"Retry-After": str(retry_after)},
                )
            bucket.append(now)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


_write_limiter = SlidingWindowRateLimiter("PUBLIC_WRITE_RATE_LIMIT_PER_MIN", default_limit=30)
_prediction_limiter = SlidingWindowRateLimiter("PUBLIC_PREDICT_RATE_LIMIT_PER_MIN", default_limit=60)
_suitability_limiter = SlidingWindowRateLimiter("PUBLIC_SUITABILITY_RATE_LIMIT_PER_MIN", default_limit=12)


def limit_write_requests(request: Request) -> None:
    _write_limiter.check(request)


def limit_prediction_requests(request: Request) -> None:
    _prediction_limiter.check(request)


def limit_suitability_requests(request: Request) -> None:
    _suitability_limiter.check(request)


def reset_rate_limiters() -> None:
    """Clear all in-memory rate-limit counters (used by automated tests)."""
    _write_limiter.reset()
    _prediction_limiter.reset()
    _suitability_limiter.reset()
