"use strict";

const FACE_MODEL_URL =
  "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/";

const grid = document.querySelector("#cameraGrid");
const cameras = [];
let personModel = null;
let modelsReady = false;

function setGlobalStatus(text) {
  document.querySelector("#globalStatus").textContent = text;
}

function setCameraStatus(camera, text, kind = "") {
  camera.status.textContent = text;
  camera.status.className = `status ${kind}`.trim();
}

function makeCamera(index) {
  const card = document.createElement("article");
  card.className = "camera-card";
  card.innerHTML = `
    <div class="camera-head">
      <strong class="camera-title">Camera ${index + 1}</strong>
      <span class="status">Stopped</span>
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
      <button data-action="night" aria-pressed="false">Night Vision: Off</button>
    </div>`;

  grid.appendChild(card);

  const camera = {
    card,
    video: card.querySelector("video"),
    canvas: card.querySelector("canvas"),
    placeholder: card.querySelector(".placeholder"),
    status: card.querySelector(".status"),
    select: card.querySelector("select"),
    stream: null,
    frameId: 0,
    busy: false,
    nightVision: false
  };

  cameras.push(camera);
}

function setCameraCount(requestedCount) {
  const count = Math.max(1, Math.min(32, Number(requestedCount) || 1));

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
      const previousValue = camera.select.value;
      camera.select.replaceChildren(new Option("Choose camera…", ""));

      devices.forEach((device, deviceIndex) => {
        camera.select.add(
          new Option(device.label || `Camera device ${deviceIndex + 1}`, device.deviceId)
        );
      });

      if (devices.some(device => device.deviceId === previousValue)) {
        camera.select.value = previousValue;
      } else if (devices.length > 0) {
        camera.select.value = devices[index % devices.length].deviceId;
      }
    });
  } catch (error) {
    console.warn("Could not enumerate cameras:", error);
  }
}

function stopCamera(camera) {
  cancelAnimationFrame(camera.frameId);
  camera.frameId = 0;

  if (camera.stream) {
    camera.stream.getTracks().forEach(track => track.stop());
  }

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
    setCameraStatus(camera, "Detection models not ready", "error");
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    setCameraStatus(camera, "Camera access requires HTTPS or localhost", "error");
    return;
  }

  stopCamera(camera);
  setCameraStatus(camera, "Starting…");

  try {
    const selectedDevice = camera.select.value;
    const videoConstraints = selectedDevice
      ? {
          deviceId: { exact: selectedDevice },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      : { facingMode: "environment" };

    camera.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: videoConstraints
    });

    camera.video.srcObject = camera.stream;
    await camera.video.play();

    camera.canvas.width = camera.video.videoWidth || 640;
    camera.canvas.height = camera.video.videoHeight || 360;
    camera.placeholder.hidden = true;

    setCameraStatus(camera, "Live · detecting", "ok");
    camera.frameId = requestAnimationFrame(() => detectFrame(camera));
    refreshCameraDevices();
  } catch (error) {
    const message =
      error.name === "NotAllowedError" ? "Camera permission denied" :
      error.name === "NotFoundError" ? "Camera not found" :
      error.name === "NotReadableError" ? "Camera busy or unavailable" :
      error.message || "Could not start camera";

    camera.stream?.getTracks().forEach(track => track.stop());
    camera.stream = null;
    camera.placeholder.hidden = false;
    camera.placeholder.textContent = message;
    setCameraStatus(camera, message, "error");
  }
}

function drawDetectionBox(context, box, label, color) {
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

async function detectFrame(camera) {
  if (!camera.stream) return;

  if (camera.busy || camera.video.readyState < 2) {
    camera.frameId = requestAnimationFrame(() => detectFrame(camera));
    return;
  }

  camera.busy = true;

  try {
    const video = camera.video;
    const canvas = camera.canvas;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const width = video.videoWidth;
    const height = video.videoHeight;

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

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

    const people = await personModel.detect(video, 12, 0.45);

    for (const detection of people) {
      if (detection.class === "person") {
        drawDetectionBox(
          context,
          detection.bbox,
          `Person ${Math.round(detection.score * 100)}%`,
          "#38e06f"
        );
      }
    }

    const faces = await faceapi.detectAllFaces(
      video,
      new faceapi.TinyFaceDetectorOptions({
        inputSize: 160,
        scoreThreshold: 0.45
      })
    );

    for (const face of faces) {
      const box = face.box;
      drawDetectionBox(
        context,
        [box.x, box.y, box.width, box.height],
        `Face ${Math.round(face.score * 100)}%`,
        "#ff4747"
      );
    }

    const personCount = people.filter(item => item.class === "person").length;
    setCameraStatus(camera, `Live · ${personCount} people · ${faces.length} faces`, "ok");
  } catch (error) {
    console.error("Detection failed:", error);
    setCameraStatus(camera, "Detection error; check console", "error");
  } finally {
    camera.busy = false;
    if (camera.stream) {
      camera.frameId = requestAnimationFrame(() => detectFrame(camera));
    }
  }
}

function isImageFile(file) {
  return file.type.startsWith("image.") || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name);
}

const selectedExamples = {
  Person: [],
  NotPerson: [],
  Faces: []
};

document.querySelectorAll("input[data-folder]").forEach(input => {
  input.addEventListener("change", () => {
    const category = input.dataset.folder;
    selectedExamples[category] = [...input.files].filter(isImageFile);
    updateExampleStatus();
  });
});

function updateExampleStatus() {
  const personCount = selectedExamples.Person.length;
  const notPersonCount = selectedExamples.NotPerson.length;
  const faceCount = selectedExamples.Faces.length;

  document.querySelector("#exampleStatus").textContent =
    `Selected locally — Person: ${personCount}, NotPerson: ${notPersonCount}, Faces: ${faceCount}. ` +
    "Faces images are not used to identify people.";
}

async function loadModels() {
  try {
    setGlobalStatus("Loading person detector…");
    personModel = await cocoSsd.load({ base: "lite_mobilenet_v2" });

    setGlobalStatus("Loading face detector…");
    await faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODEL_URL);

    modelsReady = true;
    setGlobalStatus("Models ready · footage stays in this browser");
  } catch (error) {
    console.error("Could not load detection models:", error);
    setGlobalStatus("Model loading failed · check your connection and reload");
    cameras.forEach(camera => setCameraStatus(camera, "Models unavailable", "error"));
  }
}

grid.addEventListener("click", event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const card = button.closest(".camera-card");
  const camera = cameras.find(item => item.card === card);
  if (!camera) return;

  if (button.dataset.action === "start") {
    startCamera(camera);
  } else if (button.dataset.action === "stop") {
    stopCamera(camera);
  } else if (button.dataset.action === "night") {
    camera.nightVision = !camera.nightVision;
    button.textContent = `Night Vision: ${camera.nightVision ? "On" : "Off"}`;
    button.setAttribute("aria-pressed", String(camera.nightVision));
  }
});

document.querySelector("#cameraCount").addEventListener("change", event => {
  setCameraCount(event.target.value);
});

document.querySelector("#startAll").addEventListener("click", async () => {
  // Starting serially is gentler on the browser and camera devices.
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
