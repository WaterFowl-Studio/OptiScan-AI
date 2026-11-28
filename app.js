"use strict";

const grid = document.querySelector("#cameraGrid");
const globalStatus = document.querySelector("#globalStatus");
const cameras = [];

let personModel = null;
let modelsReady = false;

function setGlobalStatus(message) {
  globalStatus.textContent = message;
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

  cameras.push({
    card,
    video: card.querySelector("video"),
    canvas: card.querySelector("canvas"),
    screen: card.querySelector(".camera-screen"),
    placeholder: card.querySelector(".placeholder"),
    status: card.querySelector(".camera-status"),
    select: card.querySelector("select"),
    stream: null,
    timer: 0,
    busy: false,
    generation: 0
  });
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

  const columns = count === 2 ? 2 : Math.ceil(Math.sqrt(count));
  grid.style.setProperty("--columns", columns);
  grid.style.setProperty("--rows", Math.ceil(count / columns));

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
    console.error("Camera list error:", error);
  }
}

function stopCamera(camera) {
  camera.generation++;
  clearTimeout(camera.timer);
  camera.timer = 0;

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
    setCameraStatus(camera, "Detection model not ready", "error");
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
      video: videoConstraints,
      audio: false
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
    scanLoop(camera, generation);
  } catch (error) {
    if (generation !== camera.generation) return;

    const message = `Camera error: ${error.message || error}`;
    camera.placeholder.hidden = false;
    camera.placeholder.textContent = message;
    setCameraStatus(camera, message, "error");
  }
}

function drawBox(context, [x, y, width, height], label) {
  const fontSize = Math.max(14, context.canvas.width / 60);

  context.save();
  context.strokeStyle = "#38e06f";
  context.lineWidth = Math.max(3, context.canvas.width / 400);
  context.strokeRect(x, y, width, height);

  context.font = `bold ${fontSize}px system-ui`;
  const textWidth = context.measureText(label).width;
  const labelY = Math.max(0, y - fontSize - 10);

  context.fillStyle = "#38e06f";
  context.fillRect(x, labelY, textWidth + 12, fontSize + 10);

  context.fillStyle = "#07100c";
  context.fillText(label, x + 6, labelY + fontSize + 2);
  context.restore();
}

function scanLoop(camera, generation) {
  if (!camera.stream || generation !== camera.generation) return;

  camera.timer = setTimeout(async () => {
    await scanFrame(camera, generation);

    if (camera.stream && generation === camera.generation) {
      scanLoop(camera, generation);
    }
  }, 200);
}

async function scanFrame(camera, generation) {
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

    setCameraStatus(camera, "Testing detector…", "ok");

    const results = await Promise.race([
      personModel.detect(video, 20, 0.3),
      new Promise((_, reject) => {
        setTimeout(
          () => reject(new Error("Detection timed out after 8 seconds")),
          8000
        );
      })
    ]);

    if (!camera.stream || generation !== camera.generation) return;

    const context = camera.canvas.getContext("2d");
    context.clearRect(0, 0, camera.canvas.width, camera.canvas.height);

    const people = results.filter(result => result.class === "person");

    for (const person of people) {
      drawBox(
        context,
        person.bbox,
        `Person ${Math.round(person.score * 100)}%`
      );
    }

    setCameraStatus(camera, `Live · ${people.length} people`, "ok");
  } catch (error) {
    console.error("Person detection error:", error);
    setCameraStatus(
      camera,
      `Detection error: ${error.message || error}`,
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

async function loadModel() {
  try {
    setGlobalStatus("Loading person detection model…");

    if (!window.cocoSsd) {
      throw new Error("COCO-SSD library did not load");
    }

    personModel = await cocoSsd.load({ base: "lite_mobilenet_v2" });
    modelsReady = true;
    setGlobalStatus("Person detection ready");
  } catch (error) {
    console.error("Model load error:", error);
    setGlobalStatus(`Model error: ${error.message || error}`);
  }
}

grid.addEventListener("click", async event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const camera = cameras.find(item => item.card.contains(button));
  if (!camera) return;

  if (button.dataset.action === "start") {
    await startCamera(camera);
  } else if (button.dataset.action === "stop") {
    stopCamera(camera);
  } else if (button.dataset.action === "fullscreen") {
    await toggleFullscreen(camera);
  } else if (button.dataset.action === "night") {
    const enabled = button.getAttribute("aria-pressed") !== "true";
    camera.video.classList.toggle("night-vision", enabled);
    button.textContent = `Night vision: ${enabled ? "on" : "off"}`;
    button.setAttribute("aria-pressed", String(enabled));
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
loadModel();
refreshCameraDevices();
