"use strict";

const FACE_MODEL_URL =
  "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/";

const DETECTION_INTERVAL_MS = 100;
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
    frameId: 0,
    busy: false,
    nightVision: false,
    generation: 0
  };

  cameras.push(camera);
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
      } else if (devices.length) {
        camera.select.value = devices[index % devices.length].deviceId;
      }
    });
  } catch (error) {
    console.error("Could not list camera devices:", error);
  }
}

function stopCamera(camera) {
  camera.generation += 1;
  cancelAnimationFrame(camera.frameId);
  camera.frameId = 0;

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
    const video = deviceId
      ? {
          deviceId: { exact: deviceId },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      : { facingMode: "environment" };

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video
    });

    // If the user stopped this camera while permission was being requested,
    // don't attach the late-arriving stream.
    if (generation !== camera.generation) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }

    camera.stream = stream;
    camera.video.srcObject = stream;
    await camera.video.play();

    if (generation !== camera.generation) return;

    camera.canvas.width = camera.video.videoWidth || 640;
    camera.canvas.height = camera.video.videoHeight || 360;
    camera.placeholder.hidden = true;

    setCameraStatus(camera, "Live", "ok");
    runLiveLoop(camera, generation);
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

  context.strokeStyle = color;
  context.lineWidth = Math.max(2, context.canvas.width / 400);
  context.strokeRect(x, y, width, height);

  context.font = `${Math.max(12, context.canvas.width / 55)}px system-ui`;
  const labelWidth = context.measureText(label).width + 10;
  const labelY = Math.max(0, y - 22);

  context.fillStyle = color;
  context.fillRect(x, labelY, labelWidth, 22);
  context.fillStyle = "#07100c";
  context.fillText(label, x + 5, labelY + 16);
}

function drawCurrentVideo(camera) {
  const video = camera.video;
  if (video.readyState < 2) return;

  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) return;

  const canvas = camera.canvas;
  const context = canvas.getContext("2d", { willReadFrequently: true });

  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  // Draw every update, so the page behaves like live video even while
  // person/face detection is processing a previous frame.
  context.drawImage(video, 0, 0, width, height);

  if (camera.nightVision) {
    const frame = context.getImageData(0, 0, width, height);

    for (let i = 0; i < frame.data.length; i += 4) {
      const gray = Math.round(
        0.299 * frame.data[i] +
        0.587 * frame.data[i + 1] +
        0.114 * frame.data[i + 2]
      );
      const inverted = 255 - gray;
      frame.data[i] = inverted;
      frame.data[i + 1] = inverted;
      frame.data[i + 2] = inverted;
    }

    context.putImageData(frame, 0, 0);
  }
}

function runLiveLoop(camera, generation) {
  if (!camera.stream || generation !== camera.generation) return;

  // Keep refreshing the displayed picture continuously. Detection is run
  // separately at a lower rate to keep it from blocking the video.
  drawCurrentVideo(camera);
  camera.frameId = requestAnimationFrame(() => runLiveLoop(camera, generation));

  if (!camera.busy) {
    detectCurrentFrame(camera, generation);
  }
}

async function detectCurrentFrame(camera, generation) {
  if (!camera.stream || generation !== camera.generation || camera.busy) return;

  camera.busy = true;
  const video = camera.video;
  const startedAt = performance.now();

  try {
    const people = await personModel.detect(video, 12, 0.45);

    if (!camera.stream || generation !== camera.generation) return;

    const faces = await faceapi.detectAllFaces(
      video,
      new faceapi.TinyFaceDetectorOptions({
        inputSize: 160,
        scoreThreshold: 0.45
      })
    );

    if (!camera.stream || generation !== camera.generation) return;

    // Redraw a fresh live frame before drawing the current detections.
    drawCurrentVideo(camera);

    const context = camera.canvas.getContext("2d");

    for (const result of people) {
      if (result.class === "person") {
        drawBox(
          context,
          result.bbox,
          `Person ${Math.round(result.score * 100)}%`,
          "#38e06f"
        );
      }
    }

    for (const face of faces) {
      drawBox(
        context,
        [face.box.x, face.box.y, face.box.width, face.box.height],
        `Face ${Math.round(face.score * 100)}%`,
        "#ff4747"
      );
    }

    const count = people.filter(item => item.class === "person").length;
    setCameraStatus(camera, `Live · ${count} people · ${faces.length} faces`, "ok");
  } catch (error) {
    if (camera.stream && generation === camera.generation) {
      console.error("Detection error:", error);
      setCameraStatus(camera, "Live · detection error", "error");
    }
  } finally {
    camera.busy = false;

    if (camera.stream && generation === camera.generation) {
      const elapsed = performance.now() - startedAt;
      const wait = Math.max(0, DETECTION_INTERVAL_MS - elapsed);

      window.setTimeout(() => {
        if (camera.stream && generation === camera.generation) {
          detectCurrentFrame(camera, generation);
        }
      }, wait);
    }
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
    setGlobalStatus("Loading models…");
    personModel = await cocoSsd.load({ base: "lite_mobilenet_v2" });
    await faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODEL_URL);

    modelsReady = true;
    setGlobalStatus("Ready");
  } catch (error) {
    console.error("Model loading error:", error);
    setGlobalStatus("Model loading failed");
  }
}

grid.addEventListener("click", async event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const card = button.closest(".camera-card");
  const camera = cameras.find(item => item.card === card);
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
