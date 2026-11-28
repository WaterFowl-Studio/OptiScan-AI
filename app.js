"use strict";

const FACE_MODEL_URL =
  "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/";

const DETECTION_INTERVAL_MS = 180;
const PERSON_SCORE_THRESHOLD = 0.3;
const FACE_SCORE_THRESHOLD = 0.35;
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
  const rows = Math.ceil(count / columns);

  grid.style.setProperty("--columns", columns);
  grid.style.setProperty("--rows", rows);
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

  const camera = {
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
    nightVision: false,
    generation: 0
  };

  cameras.push(camera);
  updateGridLayout();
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
      const oldValue = camera.select.value;
      camera.select.replaceChildren(new Option("Choose camera…", ""));

      devices.forEach((device, deviceIndex) => {
        camera.select.add(
          new Option(
            device.label || `Camera ${deviceIndex + 1}`,
            device.deviceId
          )
        );
      });

      if (devices.some(device => device.deviceId === oldValue)) {
        camera.select.value = oldValue;
      } else if (devices.length > 0) {
        camera.select.value = devices[index % devices.length].deviceId;
      }
    });
  } catch (error) {
    console.error("Could not list camera devices:", error);
  }
}

function stopCamera(camera) {
  camera.generation += 1;
  window.clearTimeout(camera.timerId);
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

async function startCamera(camera) {
  if (!modelsReady) {
    setCameraStatus(camera, "Loading models…");
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    setCameraStatus(camera, "Camera unavailable here", "error");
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
          height: { ideal: 720 },
          frameRate: { ideal: 30 }
        }
      : {
          facingMode: "environment",
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 }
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
      error.name === "NotAllowedError" ? "Permission denied" :
      error.name === "NotFoundError" ? "Camera not found" :
      error.name === "NotReadableError" ? "Camera unavailable" :
      "Could not start camera";

    camera.stream?.getTracks().forEach(track => track.stop());
    camera.stream = null;
    camera.placeholder.hidden = false;
    camera.placeholder.textContent = message;
    setCameraStatus(camera, message, "error");
  }
}

function drawBox(context, box, label, color) {
  const [x, y, width, height] = box;
  const lineWidth = Math.max(2, context.canvas.width / 500);
  const fontSize = Math.max(12, context.canvas.width / 60);

  context.save();
  context.strokeStyle = color;
  context.lineWidth = lineWidth;
  context.strokeRect(x, y, width, height);

  context.font = `600 ${fontSize}px system-ui`;
  const labelHeight = fontSize + 10;
  const labelWidth = context.measureText(label).width + 12;
  const labelY = Math.max(0, y - labelHeight);

  context.fillStyle = color;
  context.fillRect(x, labelY, labelWidth, labelHeight);
  context.fillStyle = "#07100c";
  context.fillText(label, x + 6, labelY + fontSize + 1);
  context.restore();
}

function updateCanvasSize(camera) {
  const video = camera.video;
  const canvas = camera.canvas;

  if (!video.videoWidth || !video.videoHeight) return false;

  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }

  return true;
}

function runDetectionLoop(camera, generation) {
  if (!camera.stream || generation !== camera.generation) return;

  camera.timerId = window.setTimeout(async () => {
    await detectCurrentFrame(camera, generation);

    if (camera.stream && generation === camera.generation) {
      runDetectionLoop(camera, generation);
    }
  }, DETECTION_INTERVAL_MS);
}

async function detectCurrentFrame(camera, generation) {
  if (
    !camera.stream ||
    camera.busy ||
    camera.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
    !updateCanvasSize(camera)
  ) {
    return;
  }

  camera.busy = true;

  try {
    const video = camera.video;
    const minDimension = Math.min(video.videoWidth, video.videoHeight);

    // Use a larger model input for better small-object detection.
    const inputSize = Math.max(
      320,
      Math.min(640, Math.round(minDimension / 2 / 32) * 32)
    );

    const people = await personModel.detect(
      video,
      MAX_DETECTIONS,
      PERSON_SCORE_THRESHOLD
    );

    if (!camera.stream || generation !== camera.generation) return;

    const faces = await faceapi.detectAllFaces(
      video,
      new faceapi.TinyFaceDetectorOptions({
        inputSize,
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
      drawBox(
        context,
        [face.box.x, face.box.y, face.box.width, face.box.height],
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
    if (camera.stream && generation === camera.generation) {
      console.error("Detection error:", error);
      setCameraStatus(camera, "Live · detection error", "error");
    }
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
    console.error("Fullscreen error:", error);
    setCameraStatus(camera, "Fullscreen unavailable", "error");
  }
}

async function loadModels() {
  try {
    setGlobalStatus("Loading detection models…");

    personModel = await cocoSsd.load({
      base: "mobilenet_v2"
    });

    await faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODEL_URL);

    modelsReady = true;
    setGlobalStatus("Detection ready");
  } catch (error) {
    console.error("Model loading error:", error);
    setGlobalStatus("Model loading failed");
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

    case "night":
      camera.nightVision = !camera.nightVision;
      camera.video.classList.toggle("night-vision", camera.nightVision);
      button.textContent =
        `Night vision: ${camera.nightVision ? "on" : "off"}`;
      button.setAttribute("aria-pressed", String(camera.nightVision));
      break;
  }
});

document.querySelector("#cameraCount").addEventListener("change", event => {
  setCameraCount(event.target.value);
});

document.querySelector("#startAll").addEventListener("click", async () => {
  for (const camera of cameras) {
    if (!camera.stream) {
      await startCamera(camera);
    }
  }
});

document.querySelector("#stopAll").addEventListener("click", () => {
  cameras.forEach(stopCamera);
});

setCameraCount(document.querySelector("#cameraCount").value);
loadModels();
refreshCameraDevices();
