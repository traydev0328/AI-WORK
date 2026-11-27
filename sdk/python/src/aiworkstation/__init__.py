"""PROJECT AI WORKSTATION — Python SDK.

Requires your own deployed server URL and real authentication. No AI inference is bundled.
"""
from .client import ENDPOINTS, NON_IDEMPOTENT, AiwClient, Page, Tokens
from .errors import AiwError, ApprovalRequired, IntegrityError

__version__ = "0.1.0"
__all__ = ["AiwClient", "AiwError", "ApprovalRequired", "IntegrityError", "Tokens", "Page", "ENDPOINTS", "NON_IDEMPOTENT", "__version__"]
