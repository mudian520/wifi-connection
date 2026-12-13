/* 枠ガイド付きのアプリ内カメラ */
(function () {
  "use strict";

  // 映像に対する枠の位置と大きさ(割合)
  const GUIDE = { x: 0.06, y: 0.3, width: 0.88, height: 0.4 };
  const MAX_SIDE = 2000;

  function createCamera({ onCapture }) {
    const $ = (id) => document.getElementById(id);
    const overlay = $("camera");
    const video = $("camera-video");
    const shutter = $("shutter-button");
    const message = $("camera-message");

    let stream = null;
    let session = 0; // 起動中に閉じられた場合の判定用

    const stopTracks = (target) => target?.getTracks().forEach((track) => track.stop());

    function close() {
      session++;
      stopTracks(stream);
      stream = null;
      video.srcObject = null;
      overlay.hidden = true;
      document.body.classList.remove("camera-open");
    }

    async function open() {
      close();
      const current = session;
      overlay.hidden = false;
      document.body.classList.add("camera-open");
      shutter.disabled = true;
      message.textContent = "カメラを起動しています…";

      try {
        const media = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        if (current !== session) {
          stopTracks(media);
          return;
        }
        stream = media;
        video.srcObject = media;
        await video.play();
        shutter.disabled = false;
        message.textContent = "Wi-Fi名とパスワード(またはQRコード)を枠に合わせてください";
      } catch (error) {
        if (current !== session) return;
        console.error(error);
        message.textContent =
          "カメラを起動できません。カメラの使用を許可するか、「端末のカメラを使う」を選んでください。";
      }
    }

    function capture() {
      const { videoWidth, videoHeight } = video;
      if (!videoWidth) return;

      const scale = Math.min(1, MAX_SIDE / Math.max(videoWidth, videoHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(videoWidth * scale);
      canvas.height = Math.round(videoHeight * scale);
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      close();
      onCapture(canvas, { ...GUIDE });
    }

    Object.assign($("camera-guide").style, {
      left: `${GUIDE.x * 100}%`,
      top: `${GUIDE.y * 100}%`,
      width: `${GUIDE.width * 100}%`,
      height: `${GUIDE.height * 100}%`,
    });
    shutter.addEventListener("click", capture);
    $("camera-close").addEventListener("click", close);
    // 画面を離れたらカメラを止める
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && !overlay.hidden) close();
    });

    return { open, close };
  }

  window.createCamera = createCamera;
})();
