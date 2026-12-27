"""Reject authentication overrides anywhere in the OpenSSH Match/include tree."""
from glob import glob
from pathlib import Path
import re
import shlex
import sys

POLICY = {
    "passwordauthentication": ["no"],
    "kbdinteractiveauthentication": ["no"],
    "challengeresponseauthentication": ["no"],
    "pubkeyauthentication": ["yes"],
    "authenticationmethods": ["publickey"],
}
INCLUDE_ROOT = Path("/etc/ssh")


def check(path, in_match=False, ancestors=()):
    canonical = path.resolve(strict=True)
    if canonical in ancestors or len(ancestors) >= 16:
        raise ValueError(f"recursive or over-deep SSH Include at {path}")
    ancestors = (*ancestors, canonical)
    for lineno, line in enumerate(path.read_text().splitlines(), 1):
        match = re.match(r"^\s*([A-Za-z][A-Za-z0-9]*)\s*=?\s*(.*)$", line)
        if not match:
            continue  # sshd itself diagnoses invalid directives
        keyword, raw_args = match.groups()
        keyword = keyword.lower()
        if keyword == "match":
            in_match = True
        elif keyword == "include":
            if "\\" in raw_args or re.search(r"[^\s]#", raw_args):
                raise ValueError(f"{path}:{lineno}: unsupported SSH Include quoting")
            for argument in shlex.split(raw_args, comments=True):
                # OpenSSH expands glob character classes and tilde. Refuse paths
                # this scan cannot resolve the same way as the daemon.
                if argument.startswith("~") or any(ch in argument for ch in "%[]"):
                    raise ValueError(f"{path}:{lineno}: unsupported SSH Include path")
                pattern = str(INCLUDE_ROOT / argument)
                for included in sorted(glob(pattern)):
                    # OpenSSH restores the caller's Match state after each Include.
                    check(Path(included), in_match, ancestors)
        elif in_match and keyword in POLICY:
            if [part.lower() for part in shlex.split(raw_args, comments=True)] != POLICY[keyword]:
                raise ValueError(f"{path}:{lineno}: Match changes key-only SSH policy ({keyword})")


if __name__ == "__main__":
    try:
        check(Path(sys.argv[1]))
    except (ValueError, OSError) as error:
        sys.exit(str(error))
