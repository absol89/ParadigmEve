#!/usr/bin/env python3
"""Fit/apply a Plato's Key-style centered semi-orthogonal map.

Research utility only. It never downloads models, opens network sockets, or changes
the production Local Voice path. Inputs are aligned NumPy arrays with one sample per
row. The fitted artifact is a compressed .npz file suitable for a beta sidecar.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np


def _matrix(path: str) -> np.ndarray:
    value = np.load(path, allow_pickle=False)
    if value.ndim != 2 or value.shape[0] < 2:
        raise ValueError(f"expected [N,D] with N>=2 at {path}, got {value.shape}")
    if not np.issubdtype(value.dtype, np.number):
        raise ValueError(f"expected numeric array at {path}")
    value = np.asarray(value, dtype=np.float64)
    if not np.isfinite(value).all():
        raise ValueError(f"non-finite values in {path}")
    return value


def fit(donor: np.ndarray, target: np.ndarray) -> dict[str, np.ndarray]:
    if donor.shape[0] != target.shape[0]:
        raise ValueError(f"sample mismatch: donor={donor.shape[0]} target={target.shape[0]}")
    donor_mean = donor.mean(axis=0)
    target_mean = target.mean(axis=0)
    xd = donor - donor_mean
    xt = target - target_mean
    cross_cov = xd.T @ xt
    u, singular, vh = np.linalg.svd(cross_cov, full_matrices=False)
    rotation = u @ vh
    projected = xd @ rotation
    denom = float(np.square(projected).sum())
    scale = 1.0 if denom <= 1e-12 else float(singular.sum() / denom)
    return {
        "rotation": rotation.astype(np.float32),
        "scale": np.asarray([scale], dtype=np.float32),
        "donor_mean": donor_mean.astype(np.float32),
        "target_mean": target_mean.astype(np.float32),
    }


def apply_key(donor: np.ndarray, key: dict[str, np.ndarray]) -> np.ndarray:
    return ((donor - key["donor_mean"]) @ key["rotation"] * float(key["scale"][0]) + key["target_mean"])


def cosine_rows(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    denom = np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1)
    return np.divide((a * b).sum(axis=1), denom, out=np.zeros_like(denom), where=denom > 1e-12)


def command_fit(args: argparse.Namespace) -> None:
    donor = _matrix(args.donor)
    target = _matrix(args.target)
    key = fit(donor, target)
    mapped = apply_key(donor, key)
    meta = {
        "format": "paradigmeve_platos_key_v1",
        "samples": int(donor.shape[0]),
        "donor_dim": int(donor.shape[1]),
        "target_dim": int(target.shape[1]),
        "train_mse": float(np.square(mapped - target).mean()),
        "train_cosine_mean": float(cosine_rows(mapped, target).mean()),
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(out, **key, metadata=np.asarray(json.dumps(meta, sort_keys=True)))
    print(json.dumps({"saved": str(out), **meta}, sort_keys=True))


def command_apply(args: argparse.Namespace) -> None:
    donor = _matrix(args.donor)
    with np.load(args.key, allow_pickle=False) as archive:
        key = {name: archive[name] for name in ("rotation", "scale", "donor_mean", "target_mean")}
    if donor.shape[1] != key["rotation"].shape[0]:
        raise ValueError(f"donor width {donor.shape[1]} does not match key width {key['rotation'].shape[0]}")
    mapped = apply_key(donor, key).astype(np.float32)
    np.save(args.out, mapped, allow_pickle=False)
    print(json.dumps({"saved": args.out, "shape": list(mapped.shape)}, sort_keys=True))


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description="Fit/apply a local Plato's Key Procrustes map")
    sub = root.add_subparsers(dest="command", required=True)
    fit_parser = sub.add_parser("fit")
    fit_parser.add_argument("--donor", required=True, help="aligned donor [N,D] .npy")
    fit_parser.add_argument("--target", required=True, help="aligned target [N,D] .npy")
    fit_parser.add_argument("--out", required=True, help="output .npz key")
    fit_parser.set_defaults(func=command_fit)
    apply_parser = sub.add_parser("apply")
    apply_parser.add_argument("--donor", required=True, help="donor [N,D] .npy")
    apply_parser.add_argument("--key", required=True, help="fitted .npz key")
    apply_parser.add_argument("--out", required=True, help="mapped .npy")
    apply_parser.set_defaults(func=command_apply)
    return root


if __name__ == "__main__":
    arguments = parser().parse_args()
    arguments.func(arguments)
