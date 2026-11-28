"use strict";

const FACE_MODEL_URL =
  "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/";
const ALLOWED_IMAGE = /\.(jpe?g|png|webp|gif|bmp)$/i;

const grid = document.querySelector("#cameraGrid");
const cameras = [];
let personModel;
let ready = false;

function setGlobal(text) {
  document.querySelector("#globalStatus").textContent = text;
}

function makeCamera(index) {
  const card = document.createElement("article");
  card.className = "card";
  card.innerHTML = `
    <div class="card-head">
      <strong>Camera ${index + 1}</strong>
      <span class="status">Stopped</span>
    </div>
    <div class="screen">
      <video playsinline muted></video>
      <canvas></canvas>
      <div class="placeholder">Choose a camera, then press Start</div>
    </div>
    <div class="controls">
      <select aria-label="Select camera ${index + 1}">
        <option value="">Choose camera…</option>
      </select>
      <button data-action="start">Start</button>
      <button data-action="stop">Stop</button>
      <button data-action="night" aria-pressed="false">Night Vision: Off</button>
    </div>`;
  grid.append(card);

  const camera = {
    card, video: card.querySelector("video"), canvas: card.querySelector("canvas"),
    placeholder: card.querySelector(".placeholder"),
    status: card.querySelector(".status"), select: card.querySelector("select"),
    stream: null, frame: 0, busy: false, night: false
  };
  cameras.push(camera);
}

function setCount(value) {
  const count = Math.max(1, Math.min(32, Number(value) || 1));
  while (cameras.length > count) {
    stop(cameras.pop());
    grid.lastElementChild.remove();
  }
  while (cameras.length < count) makeCamera(cameras.length);
  listDevices();
}

async function listDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices())
      .filter(d => d.kind === "videoinput");
    cameras.forEach((camera, i) => {
      const previous = camera.select.value;
      camera.select.replaceChildren(new Option("Choose camera…", ""));
      devices.forEach((d, n) =>
        camera.select.add(new Option(d.label || `Camera ${n + 1}`, d.deviceId)));
      if (devices.some(d => d.deviceId === previous)) camera.select.value = previous;
      else if (devices.length) camera.select.value = devices[i % devices.length].deviceId;
    });
  } catch (error) {
    console.warn("Could not list cameras", error);
  }
}

function status(camera, text, type = "") {
  camera.status.textContent = text;
  camera.status.className = `status ${type}`;
}

function stop(camera) {
  cancelAnimationFrame(camera.frame);
  camera.frame = 0;
  camera.stream?.getTracks().forEach(track => track.stop());
  camera.stream = null;
  camera.video.srcObject = null;
  camera.busy = false;
  camera.canvas.getContext("2d").clearRect(0, 0, camera.canvas.width, camera.canvas.height);
  camera.placeholder.hidden = false;
  camera.placeholder.textContent = "Choose a camera, then press Start";
  status(camera, "Stopped");
}

async function start(camera) {
  if (!ready) return status(camera, "Models not ready", "error");
  if (!navigator.mediaDevices?.getUserMedia) return status(camera, "Use HTTPS or localhost", "error");

  stop(camera);
  status(camera, "Starting…");

  try {
    const selected = camera.select.value;
    camera.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: selected
        ? { deviceId: { exact: selected }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: "environment" }
    });
    camera.video.srcObject = camera.stream;
    await camera.video.play();
    camera.canvas.width = camera.video.videoWidth;
    camera.canvas.height = camera.video.videoHeight;
    camera.placeholder.hidden = true;
    status(camera, "Live · detecting", "ok");
    camera.frame = requestAnimationFrame(() => detect(camera));
    listDevices();
  } catch (error) {
    const message = error.name === "NotAllowedError" ? "Permission denied"
      : error.name === "NotFoundError" ? "Camera not found"
      : error.name === "NotReadableError" ? "Camera busy/unavailable"
      : error.message || "Could not start camera";
    camera.stream?.getTracks().forEach(track => track.stop());
    camera.stream = null;
    camera.placeholder.hidden = false;
    camera.placeholder.textContent = message;
    status(camera, message, "error");
  }
}

function box(ctx, [x, y, w, h], label, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, ctx.canvas.width / 400);
  ctx.strokeRect(x, y, w, h);
  ctx.font = `${Math.max(12, ctx.canvas.width / 55)}px system-ui`;
  const labelWidth = ctx.measureText(label).width + 10;
  const labelY = Math.max(0, y - 22);
  ctx.fillStyle = color;
  ctx.fillRect(x, labelY, labelWidth, 22);
  ctx.fillStyle = "#07100c";
  ctx.fillText(label, x + 5, labelY + 16);
}

async function detect(camera) {
  if (!camera.stream) return;
  if (camera.busy || camera.video.readyState < 2) {
    camera.frame = requestAnimationFrame(() => detect(camera));
    return;
  }

  camera.busy = true;
  try {
    const video = camera.video;
    const canvas = camera.canvas;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const width = canvas.width = video.videoWidth;
    const height = canvas.height = video.videoHeight;

    ctx.drawImage(video, 0, 0, width, height);
    if (camera.night) {
      const image = ctx.getImageData(0, 0, width, height);
      for (let i = 0; i < image.data.length; i += 4) {
        const gray = Math.round(
          0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2]
        );
        image.data[i] = image.data[i + 1] = image.data[i + 2] = 255 - gray;
      }
      ctx.putImageData(image, 0, 0);
    }

    const people = await personModel.detect(video, 12, 0.45);
    for (const result of people) {
      if (result.class === "person") {
        box(ctx, result.bbox,
          `Person ${Math.round(result.score * 100)}%`, "#38e06f");
      }
    }

    const faces = await faceapi.detectAllFaces(
      video,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 160, scoreThreshold: 0.45 })
    );
    for (const face of faces) {
      const b = face.box;
      box(ctx, [b.x, b.y, b.width, b.height],
        `Face ${Math.round(face.score * 100)}%`, "#ff4747");
    }

    status(camera, `Live · ${people.filter(p => p.class === "person").length} people · ${faces.length} faces`, "ok");
  } catch (error) {
    console.error(error);
    status(camera, "Detection error; see console", "error");
  } finally {
    camera.busy = false;
    if (camera.stream) camera.frame = requestAnimationFrame(() => detect(camera));
  }
}

/*
 * A static page cannot discover arbitrary filenames in a folder at runtime.
 * build-image-list.py generates data/images.json before deployment.
 */
async function loadExamples() {
  const output = document.querySelector("#exampleStatus");
  try {
    const response = await fetch("./data/images.json");
    if (!response.ok) throw new Error("No image list");
    const manifest = await response.json();

    let loaded = 0;
    for (const category of ["Person", "NotPerson"]) {
      for (const path of manifest[category] || []) {
        if (!ALLOWED_IMAGE.test(path)) continue;
        const image = new Image();
        image.src = `./data/${category}/${path.split("/").map(encodeURIComponent).join("/")}`;
        await new Promise(resolve => {
          image.onload = () => { loaded++; resolve(); };
          image.onerror = resolve;
        });
      }
    }
    output.textContent = loaded
      ? `${loaded} optional image example(s) found. These do not train the person detector.`
      : "No example images found; optional examples skipped. Camera detection still works.";
  } catch {
    output.textContent =
      "No generated image list found; optional examples skipped. Camera detection still works.";
  }
  // Faces is intentionally not loaded for identification.
}

async function loadModels() {
  try {
    setGlobal("Loading person detector…");
    personModel = await cocoSsd.load({ base: "lite_mobilenet_v2" });
    setGlobal("Loading face detector…");
    await faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODEL_URL);
    ready = true;
    setGlobal("Models ready · processing stays in browser");
  } catch (error) {
    console.error(error);
    setGlobal("Model load failed; check internet connection and reload");
    cameras.forEach(camera => status(camera, "Models unavailable", "error"));
  }
}

grid.addEventListener("click", event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const camera = cameras[[...grid.children].indexOf(button.closest(".card"))];
  if (!camera) return;

  if (button.dataset.action === "start") start(camera);
  if (button.dataset.action === "stop") stop(camera);
  if (button.dataset.action === "night") {
    camera.night = !camera.night;
    button.textContent = `Night Vision: ${camera.night ? "On" : "Off"}`;
    button.setAttribute("aria-pressed", String(camera.night));
  }
});

document.querySelector("#cameraCount").addEventListener("change", event => setCount(event.target.value));
document.querySelector("#startAll").addEventListener("click", async () => {
  for (const camera of cameras) if (!camera.stream) await start(camera);
});
document.querySelector("#stopAll").addEventListener("click", () => cameras.forEach(stop));

setCount(document.querySelector("#cameraCount").value);
loadModels();
loadExamples();
listDevices();
