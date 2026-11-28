"use strict";

const FACE_MODEL_URL =
  "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/";

const DETECTION_INTERVAL_MS = 150;
const PERSON_SCORE_THRESHOLD = 0.3;
const FACE_SCORE_THRESHOLD = 0.4;
const MAX_DETECTIONS = 20;

const grid = document.querySelector("#cameraGrid");
const cameras = [];

let personModel = null;
let modelsReady = false;

function setGlobalStatus(message) {
  document.querySelector("#globalStatus").textContent = message;
}

function setCameraStatus(camera, message, type = "") {
  camera.status.textContent = message;
  camera.status.className = `camera-status ${type}`.trim();
}

function updateGridLayout() {
  const count = Math.max(1, cameras.length);
  const columns = count === 2 ? 2 : Math.ceil(Math.sqrt(count));
  grid.style.setProperty("--columns", columns);
  grid.style.setProperty("--rows", Math.ceil(count / columns));
}

function makeCamera(index) {
  const card = document.createElement("article");
  card.className = "camera-card";
  card.innerHTML = `
    <div class="camera-head">
      <strong class="camera-title">Camera ${index + 1}</strong>
      <span class="camera-status">Stopped</span>
    </div>
    <div class="camera-screen">
      <video playsinline muted></video>
      <canvas></canvas>
      <div class="placeholder">Choose a camera, then press Start</div>
    </div>
    <div class="camera-controls">
      <select aria-label="Select camera ${index + 1}">
        <option value="">Choose camera…</option>
      </select>
      <button data-action="start">Start</button>
      <button data-action="stop">Stop</button>
      <button data-action="fullscreen">Fullscreen</button>
      <button data-action="night" aria-pressed="false">Night vision: off</button>
    </div>
  `;

  grid.appendChild(card);

  cameras.push({
    card,
    video: card.querySelector("video"),
    canvas: card.querySelector("canvas"),
    screen: card.querySelector(".camera-screen"),
    placeholder: card.querySelector(".placeholder"),
    status: card.querySelector(".camera-status"),
    select: card.querySelector("select"),
    stream: null,
    timerId: 0,
    busy: false,
    generation: 0
  });

  updateGridLayout();
}

function stopCamera(camera) {
  camera.generation++;
  clearTimeout(camera.timerId);
  camera.timerId = 0;

  camera.stream?.getTracks().forEach(track => track.stop());
  camera.stream = null;
  camera.video.srcObject = null;
  camera.busy = false;

  const context = camera.canvas.getContext("2d");
  context.clearRect(0, 0, camera.canvas.width, camera.canvas.height);

  camera.placeholder.hidden = false;
  camera.placeholder.textContent = "Choose a camera, then press Start";
  setCameraStatus(camera, "Stopped");
}

function setCameraCount(value) {
  const count = Math.max(1, Math.min(32, Number(value) || 1));

  while (cameras.length > count) {
    const camera = cameras.pop();
    stopCamera(camera);
    camera.card.remove();
  }

  while (cameras.length < count) {
    makeCamera(cameras.length);
  }

  updateGridLayout();
  refreshCameraDevices();
}

async function refreshCameraDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;

  try {
    const devices = (await navigator.mediaDevices.enumerateDevices())
      .filter(device => device.kind === "videoinput");

    cameras.forEach((camera, index) => {
      const previousId = camera.select.value;
      camera.select.replaceChildren(new Option("Choose camera…", ""));

      devices.forEach((device, deviceIndex) => {
        camera.select.add(
          new Option(
            device.label || `Camera ${deviceIndex + 1}`,
            device.deviceId
          )
        );
      });

      if (devices.some(device => device.deviceId === previousId)) {
        camera.select.value = previousId;
      } else if (devices.length) {
        camera.select.value = devices[index % devices.length].deviceId;
      }
    });
  } catch (error) {
    console.error("Could not list camera devices:", error);
  }
}

async function startCamera(camera) {
  if (!modelsReady) {
    setCameraStatus(camera, "Detection models are not ready", "error");
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    setCameraStatus(camera, "Camera access is unavailable", "error");
    return;
  }

  stopCamera(camera);
  const generation = camera.generation;
  setCameraStatus(camera, "Starting…");

  try {
    const deviceId = camera.select.value;
    const videoConstraints = deviceId
      ? {
          deviceId: { exact: deviceId },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      : {
          facingMode: "environment",
          width: { ideal: 1280 },
          height: { ideal: 720 }
        };

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: videoConstraints
    });

    if (generation !== camera.generation) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }

    camera.stream = stream;
    camera.video.srcObject = stream;
    await camera.video.play();

    if (generation !== camera.generation) return;

    camera.placeholder.hidden = true;
    setCameraStatus(camera, "Live · scanning", "ok");
    runDetectionLoop(camera, generation);
    refreshCameraDevices();
  } catch (error) {
    if (generation !== camera.generation) return;

    const message =
      error.name === "NotAllowedError" ? "Camera permission denied" :
      error.name === "NotFoundError" ? "Camera not found" :
      error.name === "NotReadableError" ? "Camera is in use" :
      `Camera error: ${error.message || error}`;

    camera.stream?.getTracks().forEach(track => track.stop());
    camera.stream = null;
    camera.placeholder.hidden = false;
    camera.placeholder.textContent = message;
    setCameraStatus(camera, message, "error");
  }
}

function drawBox(context, box, label, color) {
  const [x, y, width, height] = box;
  const fontSize = Math.max(12, context.canvas.width / 60);
  const labelHeight = fontSize + 10;

  context.save();
  context.lineWidth = Math.max(2, context.canvas.width / 500);
  context.strokeStyle = color;
  context.strokeRect(x, y, width, height);

  context.font = `600 ${fontSize}px system-ui`;
  const labelWidth = context.measureText(label).width + 12;
  const labelY = Math.max(0, y - labelHeight);

  context.fillStyle = color;
  context.fillRect(x, labelY, labelWidth, labelHeight);
  context.fillStyle = "#07100c";
  context.fillText(label, x + 6, labelY + fontSize + 1);
  context.restore();
}

function runDetectionLoop(camera, generation) {
  if (!camera.stream || generation !== camera.generation) return;

  camera.timerId = setTimeout(async () => {
    await detectCurrentFrame(camera, generation);

    if (camera.stream && generation === camera.generation) {
      runDetectionLoop(camera, generation);
    }
  }, DETECTION_INTERVAL_MS);
}

async function detectCurrentFrame(camera, generation) {
  const video = camera.video;

  if (
    !camera.stream ||
    camera.busy ||
    video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
    !video.videoWidth ||
    !video.videoHeight
  ) {
    return;
  }

  camera.busy = true;

  try {
    camera.canvas.width = video.videoWidth;
    camera.canvas.height = video.videoHeight;

    const people = await personModel.detect(
      video,
      MAX_DETECTIONS,
      PERSON_SCORE_THRESHOLD
    );

    if (!camera.stream || generation !== camera.generation) return;

    const faces = await faceapi.detectAllFaces(
      video,
      new faceapi.TinyFaceDetectorOptions({
        inputSize: 320,
        scoreThreshold: FACE_SCORE_THRESHOLD
      })
    );

    if (!camera.stream || generation !== camera.generation) return;

    const context = camera.canvas.getContext("2d");
    context.clearRect(0, 0, camera.canvas.width, camera.canvas.height);

    const detectedPeople = people.filter(result => result.class === "person");

    for (const person of detectedPeople) {
      drawBox(
        context,
        person.bbox,
        `Person ${Math.round(person.score * 100)}%`,
        "#38e06f"
      );
    }

    for (const face of faces) {
      const { x, y, width, height } = face.box;
      drawBox(
        context,
        [x, y, width, height],
        `Face ${Math.round(face.score * 100)}%`,
        "#ff4747"
      );
    }

    setCameraStatus(
      camera,
      `Live · ${detectedPeople.length} people · ${faces.length} faces`,
      "ok"
    );
  } catch (error) {
    console.error("Detection failed:", error);
    setCameraStatus(
      camera,
      `Detection failed: ${error.message || error}`,
      "error"
    );
  } finally {
    camera.busy = false;
  }
}

async function toggleFullscreen(camera) {
  try {
    if (document.fullscreenElement === camera.screen) {
      await document.exitFullscreen();
    } else {
      await camera.screen.requestFullscreen();
    }
  } catch (error) {
    setCameraStatus(camera, `Fullscreen error: ${error.message}`, "error");
  }
}

async function loadModels() {
  try {
    setGlobalStatus("Loading detection models…");

    personModel = await cocoSsd.load({
      base: "lite_mobilenet_v2"
    });

    await faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODEL_URL);

    modelsReady = true;
    setGlobalStatus("Detection ready");
  } catch (error) {
    console.error("Model loading failed:", error);
    setGlobalStatus(`Model loading failed: ${error.message || error}`);
  }
}

grid.addEventListener("click", async event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const camera = cameras.find(
    item => item.card === button.closest(".camera-card")
  );
  if (!camera) return;

  switch (button.dataset.action) {
    case "start":
      await startCamera(camera);
      break;

    case "stop":
      stopCamera(camera);
      break;

    case "fullscreen":
      await toggleFullscreen(camera);
      break;

    case "night": {
      const enabled = button.getAttribute("aria-pressed") !== "true";
      camera.video.classList.toggle("night-vision", enabled);
      button.textContent = `Night vision: ${enabled ? "on" : "off"}`;
      button.setAttribute("aria-pressed", String(enabled));
      break;
    }
  }
});

document.querySelector("#cameraCount").addEventListener("change", event => {
  setCameraCount(event.target.value);
});

document.querySelector("#startAll").addEventListener("click", async () => {
  for (const camera of cameras) {
    if (!camera.stream) await startCamera(camera);
  }
});

document.querySelector("#stopAll").addEventListener("click", () => {
  cameras.forEach(stopCamera);
});

setCameraCount(document.querySelector("#cameraCount").value);
loadModels();
refreshCameraDevices();
