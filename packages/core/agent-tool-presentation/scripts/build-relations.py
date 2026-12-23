"""Build the offline term index from pinned public models. See models/NOTICE.txt."""
import hashlib
import json
import re
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
from safetensors.numpy import load_file
from tokenizers import Tokenizer


def checkpoint(path, digest):
    file = Path(sys.argv[1]) / path
    with file.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError(f"Unexpected checkpoint contents in {path}")
    return str(file)


def vocabulary():
    base = "minishlab/potion-retrieval-32M/"
    tokenizer = checkpoint(base + "tokenizer.json", "7d75cbc54318138807c401b0f0c9721117c628b39de8e8e0edb6cb17e0ee7d18")
    weights = checkpoint(base + "model.safetensors", "07609e5bd33aad37900b3fd62f4ec96f6daec88ca4d46b9d8b928bfababf6ea0")
    tokens = json.loads(Path(tokenizer).read_text())["model"]["vocab"]
    words = sorted(word for word in tokens if re.fullmatch("[a-z]{2,}", word))
    vectors = load_file(weights)["embeddings"][[tokens[word] for word in words]]
    return words, vectors / (np.linalg.norm(vectors, axis=1, keepdims=True) + 1e-8)


def contextual(words):
    base = "Xenova/all-MiniLM-L6-v2/"
    tokenizer = Tokenizer.from_file(checkpoint(base + "tokenizer.json", "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0"))
    tokenizer.no_padding()
    weights = checkpoint(base + "model_quantized.onnx", "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    model = ort.InferenceSession(weights, options, providers=["CPUExecutionProvider"])
    pieces = [row.ids for row in tokenizer.encode_batch(words)]
    vectors = np.empty((len(words), 384), dtype=np.float32)
    # Equal-length batches need no padding during mean pooling.
    for length in sorted(set(map(len, pieces))):
        rows = [i for i, ids in enumerate(pieces) if len(ids) == length]
        for start in range(0, len(rows), 128):
            batch = rows[start:start + 128]
            ids = np.array([pieces[i] for i in batch], dtype=np.int64)
            inputs = {"input_ids": ids, "attention_mask": np.ones_like(ids), "token_type_ids": np.zeros_like(ids)}
            vectors[batch] = model.run(None, {i.name: inputs[i.name] for i in model.get_inputs()})[0].mean(axis=1)
    vectors /= np.linalg.norm(vectors, axis=1, keepdims=True)
    vectors -= vectors.mean(axis=0)
    return vectors / (np.linalg.norm(vectors, axis=1, keepdims=True) + 1e-9)


def installed_model(words):
    # Use the runtime tokenizer and packed weights, including their quantization.
    program = """
        import { readFileSync } from 'node:fs'
        import { createHash } from 'node:crypto'
        import { DEFAULT_MODEL, StaticModel } from 'mini-semantic-search'
        const data = readFileSync(DEFAULT_MODEL)
        const hash = createHash('sha256').update(data).digest('hex')
        if (hash !== '64467c23c78e6b2ad9eaa1704c3c786db60a49f1aa4cc19b743afc0b6bd35ee0') throw Error('Unexpected Potion Base model')
        const model = StaticModel.fromBytes(data)
        const words = JSON.parse(readFileSync(0, 'utf8'))
        const vectors = new Float32Array(words.length * model.dims)
        words.forEach((word, i) => vectors.set(model.embed(word), i * model.dims))
        process.stdout.write(Buffer.from(vectors.buffer))
        process.stdout.write(Buffer.from(words.map(word => Number(model.has(word)))))
    """
    data = subprocess.run(
        ["node", "--input-type=module", "-e", program],
        cwd=Path(__file__).resolve().parents[1], input=json.dumps(words).encode(),
        stdout=subprocess.PIPE, check=True,
    ).stdout
    return np.frombuffer(data[:-len(words)], np.float32).reshape(-1, 256).copy(), np.frombuffer(data[-len(words):], bool)


def associations(vectors, count, flag, base, mini, whole):
    # Reserve the low four bits for the model. Sort by source, destination, then model.
    matrix = torch.from_numpy(vectors)
    for start in range(0, len(vectors), 512):
        scores = matrix[start:start + 512] @ matrix.T
        scores[:, start:].fill_diagonal_(-1)
        neighbors = scores.topk(count).indices.numpy()
        left = np.repeat(np.arange(start, start + len(neighbors)), count)
        right = neighbors.flatten()
        if flag != 1:
            # Reject weak neighbors when neither spelling is a complete token or the two encoders disagree.
            keep = whole[left] | whole[right]
            for model, minimum in ((base, 0.14), (mini, 0.15)):
                keep &= np.einsum("ij,ij->i", model[left], model[right]) >= minimum
            left, right = left[keep], right[keep]
        yield ((left << 16 | right) << 4) | flag
        yield ((right << 16 | left) << 4) | flag


def build():
    words, static = vocabulary()
    if len(words) > 65535:
        raise ValueError("Vocabulary exceeds 16-bit indices")
    torch.set_num_threads(6)
    mini = contextual(words)
    base, whole = installed_model(words)
    edges = []
    for vectors, count, flag in [(np.hstack((static, mini)), 24, 1), (base, 48, 2), (mini, 96, 4)]:
        edges.extend(associations(vectors, count, flag, base, mini, whole))
    # Question words predict likely answer types. Only the question-to-answer direction is relevant.
    for word in "how when where who what why which many much".split():
        source = words.index(word)
        neighbors = np.argsort(-(mini @ mini[source]))[1:385]
        edges.append(((source << 16 | neighbors) << 4) | 8)
    packed = np.sort(np.concatenate(edges))
    pairs = packed >> 4
    first = np.flatnonzero(np.r_[True, pairs[1:] != pairs[:-1]])
    flags = np.bitwise_or.reduceat((packed & 15).astype("u1"), first)
    pairs = pairs[first]
    offsets = np.searchsorted(pairs, np.arange(len(words) + 1) << 16).astype("<u4")
    names = "\n".join(words).encode("ascii")
    out = Path(__file__).resolve().parents[1] / "models" / "relations.bin"
    out.write_bytes(struct.pack("<I", len(names)) + names + offsets.tobytes() + pairs.astype("<u2").tobytes() + flags.tobytes())
    print(out, out.stat().st_size, hashlib.sha256(out.read_bytes()).hexdigest())


if __name__ == "__main__":
    build()
