from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import Callable, Iterable, Optional

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.config import Settings, get_settings
from app.models.schemas import UserProfile, UserRole

bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(password: str, salt: Optional[str] = None) -> str:
    salt_val = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt_val.encode("utf-8"),
        200_000,
    ).hex()
    return f"pbkdf2_sha256${salt_val}${digest}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, salt, expected = stored_hash.split("$", 2)
    except ValueError:
        return False
    if scheme != "pbkdf2_sha256":
        return False
    candidate = hash_password(password, salt=salt)
    return hmac.compare_digest(candidate, stored_hash)


def create_local_access_token(user: UserProfile, settings: Settings) -> str:
    now = datetime.now(timezone.utc)
    exp = now + timedelta(minutes=settings.app_jwt_expire_minutes)
    payload = {
        "sub": user.id,
        "email": user.email,
        "role": user.role,
        "status": user.status,
        "iss": "ecpms-local",
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, settings.app_jwt_secret, algorithm="HS256")


def decode_local_access_token(token: str, settings: Settings) -> dict:
    try:
        return jwt.decode(
            token,
            settings.app_jwt_secret,
            algorithms=["HS256"],
            issuer="ecpms-local",
        )
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired. Please sign in again.",
        ) from exc
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token.",
        ) from exc


def create_download_token(media_id: str, user_id: str, settings: Settings) -> str:
    now = datetime.now(timezone.utc)
    exp = now + timedelta(seconds=settings.signed_url_ttl_seconds)
    payload = {
        "sub": user_id,
        "media_id": media_id,
        "iss": "ecpms-media",
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, settings.app_jwt_secret, algorithm="HS256")


def verify_download_token(token: str, media_id: str, settings: Settings) -> dict:
    try:
        payload = jwt.decode(
            token,
            settings.app_jwt_secret,
            algorithms=["HS256"],
            issuer="ecpms-media",
        )
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Download link is invalid or expired.",
        ) from exc
    if payload.get("media_id") != media_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Download token does not match requested file.",
        )
    return payload


def get_repo(request: Request):
    return request.app.state.repo


def get_app_settings(request: Request) -> Settings:
    return getattr(request.app.state, "settings", None) or get_settings()


def get_current_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
) -> UserProfile:
    if not credentials or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
        )
    token = credentials.credentials
    repo = get_repo(request)
    settings = get_app_settings(request)
    user = repo.verify_access_token(token, settings)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token.",
        )
    return user


def require_approved(user: UserProfile = Depends(get_current_user)) -> UserProfile:
    if user.status != "approved" or user.role is None:
        detail = (
            "Your account is pending administrator approval."
            if user.status == "pending"
            else f"Your account is currently {user.status} and cannot access operational records."
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=detail,
        )
    return user


def require_roles(*allowed_roles: UserRole) -> Callable[[UserProfile], UserProfile]:
    role_set = set(allowed_roles)

    def dependency(user: UserProfile = Depends(require_approved)) -> UserProfile:
        if user.role not in role_set:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to perform this action.",
            )
        return user

    return dependency


def ensure_check_post_access(
    user: UserProfile,
    check_post_id: str,
    allowed_unscoped_roles: Iterable[UserRole] = ("admin", "supervisor"),
) -> None:
    if user.role in allowed_unscoped_roles:
        return
    assigned = set(user.assignedCheckPostIds or [])
    if user.checkPostId:
        assigned.add(user.checkPostId)
    if check_post_id not in assigned:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not assigned to this check post.",
        )
