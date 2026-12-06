// The guided body scan. The phone stands upright on a tripod; you step back
// and its voice talks you through four still poses: front, then a quarter
// turn at a time. Each pose keeps two frames of: the LiDAR depth, your outline
// and your joints (both from Vision, on the photo), and which way is down.
// Nothing leaves the phone from here; JavaScript does the measuring
// (measureBody in packages/shared) and shows the numbers before saving.
import ARKit
import AVFoundation
import CoreImage
import UIKit
import Vision

final class BodyCaptureViewController: UIViewController, ARSessionDelegate, AVSpeechSynthesizerDelegate, CaptureScreen {
  var onFinish: ((DepthCaptureResult) -> Void)?
  private let sceneView = ARSCNView()
  private let hint = UILabel()
  private let startButton = UIButton(type: .system)
  private let closeButton = UIButton(type: .system)
  private let voice = AVSpeechSynthesizer()
  private let work = DispatchQueue(label: "forkbell.body-scan", qos: .userInitiated)
  private let context = CIContext()
  private var spoken: CheckedContinuation<Void, Never>?
  private var poses: [String: [[String: Any]]] = [:]
  private var running = false
  private var done = false

  override var prefersStatusBarHidden: Bool { true }
  override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    voice.delegate = self

    sceneView.frame = view.bounds
    sceneView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    sceneView.automaticallyUpdatesLighting = false
    sceneView.session.delegate = self
    view.addSubview(sceneView)

    hint.text = "Starting the LiDAR camera…"
    hint.textColor = .white
    hint.font = .systemFont(ofSize: 17, weight: .semibold)
    hint.textAlignment = .center
    hint.numberOfLines = 0
    hint.backgroundColor = UIColor.black.withAlphaComponent(0.5)
    hint.layer.cornerRadius = 12
    hint.clipsToBounds = true
    hint.accessibilityTraits = .updatesFrequently
    hint.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(hint)

    var start = UIButton.Configuration.filled()
    start.title = "Start"
    start.baseBackgroundColor = .white
    start.baseForegroundColor = .black
    start.cornerStyle = .capsule
    start.contentInsets = NSDirectionalEdgeInsets(top: 14, leading: 36, bottom: 14, trailing: 36)
    startButton.configuration = start
    startButton.isEnabled = false
    startButton.accessibilityHint = "Then step back about two metres; the phone tells you when to turn."
    startButton.addTarget(self, action: #selector(begin), for: .touchUpInside)
    startButton.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(startButton)

    closeButton.setTitle("Cancel", for: .normal)
    closeButton.setTitleColor(.white, for: .normal)
    closeButton.titleLabel?.font = .systemFont(ofSize: 17, weight: .semibold)
    closeButton.addTarget(self, action: #selector(cancel), for: .touchUpInside)
    closeButton.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(closeButton)

    let g = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      hint.topAnchor.constraint(equalTo: g.topAnchor, constant: 16),
      hint.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 20),
      hint.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -20),
      hint.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      startButton.centerXAnchor.constraint(equalTo: g.centerXAnchor),
      startButton.bottomAnchor.constraint(equalTo: g.bottomAnchor, constant: -24),
      startButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 52),
      closeButton.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 24),
      closeButton.centerYAnchor.constraint(equalTo: startButton.centerYAnchor),
      closeButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
    ])
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    UIApplication.shared.isIdleTimerDisabled = true
    let config = ARWorldTrackingConfiguration()
    var semantics: ARConfiguration.FrameSemantics = [.sceneDepth]
    if ARWorldTrackingConfiguration.supportsFrameSemantics(.smoothedSceneDepth) { semantics.insert(.smoothedSceneDepth) }
    config.frameSemantics = semantics
    sceneView.session.run(config, options: [.resetTracking, .removeExistingAnchors])
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    UIApplication.shared.isIdleTimerDisabled = false
    sceneView.session.pause()
    voice.stopSpeaking(at: .immediate)
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  /// Which way is down, in upright-photo camera terms (x right, y down, z forward); level is (0, 1, 0).
  static func gravity(_ transform: simd_float4x4) -> SIMD3<Double> {
    let r = simd_float3x3(simd_make_float3(transform.columns.0), simd_make_float3(transform.columns.1), simd_make_float3(transform.columns.2))
    let g = r.transpose * SIMD3<Float>(0, -1, 0)
    // The sensor is landscape; turned upright, its +y is the photo's right and its +x is down.
    return SIMD3(Double(g.y), Double(g.x), Double(-g.z))
  }

  // Before starting: wait for depth, and for the phone to be level.
  func session(_ session: ARSession, didUpdate frame: ARFrame) {
    guard !running, !done else { return }
    let depthReady = (frame.smoothedSceneDepth ?? frame.sceneDepth) != nil
    let g = BodyCaptureViewController.gravity(frame.camera.transform)
    let tilt = acos(min(1, g.y / max(1e-6, simd_length(g)))) * 180 / .pi
    let level = tilt <= 3
    startButton.isEnabled = depthReady && level
    hint.text = !depthReady
      ? "Starting the LiDAR camera…"
      : level
        ? "Phone upright on the tripod at waist height, with clear floor about 2 m in front. Wear fitted clothes. Tap Start, then step back and face the phone."
        : "Level the phone on the tripod: it’s tilted \(Int(tilt.rounded()))°."
  }

  func session(_ session: ARSession, didFailWithError error: Error) {
    finish(.failed("The LiDAR camera stopped: \(error.localizedDescription)"))
  }

  @objc private func cancel() {
    finish(.cancelled)
  }

  @objc private func begin() {
    guard !running, !done else { return }
    running = true
    startButton.isHidden = true
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
    try? AVAudioSession.sharedInstance().setActive(true)
    Task { @MainActor in await self.guide() }
  }

  @MainActor private func guide() async {
    await say("Step back about two metres, so all of you is in view. Face the phone, feet hip-width apart, arms held a little out from your sides.")
    await wait(4)
    let steps = [
      ("front", "Hold still."),
      ("left", "Turn a quarter to your right. Hold still."),
      ("back", "Another quarter turn to your right. Hold still."),
      ("right", "And one more quarter turn. Hold still."),
    ]
    for (pose, line) in steps {
      if done { return }
      await say(line)
      await wait(1.5)
      for _ in 0..<2 {
        grab(pose)
        await wait(0.5)
      }
    }
    if done { return }
    await say("Done. You can come back to the phone.")
    hint.text = "Measuring…"
    // The queue is serial, so this runs after every frame above is ready.
    work.async { [weak self] in
      DispatchQueue.main.async {
        guard let self else { return }
        if ["front", "left"].allSatisfy({ (self.poses[$0]?.count ?? 0) > 0 }) {
          self.finish(.captured(self.poses))
        } else {
          self.finish(.failed("Couldn’t see you clearly. Try again with all of you in view, in good light."))
        }
      }
    }
  }

  private func say(_ text: String) async {
    hint.text = text
    await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
      spoken = c
      voice.speak(AVSpeechUtterance(string: text))
    }
  }

  private func wait(_ seconds: Double) async {
    try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { self.spoken?.resume(); self.spoken = nil }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { self.spoken?.resume(); self.spoken = nil }
  }

  /// Take the current frame; the heavy work (Vision) happens off the main thread.
  private func grab(_ pose: String) {
    guard let frame = sceneView.session.currentFrame, let depth = frame.smoothedSceneDepth ?? frame.sceneDepth else { return }
    let image = frame.capturedImage
    let down = BodyCaptureViewController.gravity(frame.camera.transform)
    // Copy the photo and depth now: ARKit reuses its buffers.
    var upright = CIImage(cvPixelBuffer: image).oriented(.right)
    upright = upright.transformed(by: CGAffineTransform(translationX: -upright.extent.origin.x, y: -upright.extent.origin.y))
    let scale = min(1, 1440 / max(upright.extent.width, upright.extent.height))
    upright = upright.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
    guard
      let photo = context.createCGImage(upright, from: upright.extent),
      let fields = DepthCaptureViewController.depthFields(imageW: CVPixelBufferGetWidth(image), imageH: CVPixelBufferGetHeight(image), intrinsics: frame.camera.intrinsics, depthMap: depth.depthMap, confidenceMap: depth.confidenceMap),
      let dw = fields["width"] as? Int, let dh = fields["height"] as? Int
    else { return }
    work.async { [weak self] in
      // The outline at three times the depth map's size: sharper edges, same view.
      guard let found = BodyCaptureViewController.person(photo, width: dw * 3, height: dh * 3) else { return }
      var out = fields
      out["mask"] = DepthCaptureViewController.data(found.mask).base64EncodedString()
      out["maskWidth"] = dw * 3
      out["maskHeight"] = dh * 3
      out["joints"] = found.joints
      out["gravity"] = [down.x, down.y, down.z]
      DispatchQueue.main.async { self?.poses[pose, default: []].append(out) }
    }
  }

  /// Your outline (1 = you) at width × height, and your joints in those pixels. Nil if no one is there.
  static func person(_ photo: CGImage, width mw: Int, height mh: Int) -> (mask: [UInt8], joints: [String: [Double]])? {
    let outline = VNGeneratePersonSegmentationRequest()
    outline.qualityLevel = .accurate
    outline.outputPixelFormat = kCVPixelFormatType_OneComponent8
    let body = VNDetectHumanBodyPoseRequest()
    do {
      try VNImageRequestHandler(cgImage: photo).perform([outline, body])
    } catch {
      return nil
    }
    guard let matte = outline.results?.first?.pixelBuffer, let read = DepthCaptureViewController.readPixels(matte, UInt8.self) else { return nil }
    let (sw, sh, px) = read
    var mask = [UInt8](repeating: 0, count: mw * mh)
    var any = false
    for y in 0..<mh {
      let row = min(sh - 1, y * sh / mh) * sw
      for x in 0..<mw where px[row + min(sw - 1, x * sw / mw)] > 127 {
        mask[y * mw + x] = 1
        any = true
      }
    }
    guard any else { return nil }
    let names: [(String, VNHumanBodyPoseObservation.JointName)] = [
      ("leftShoulder", .leftShoulder), ("rightShoulder", .rightShoulder), ("rightElbow", .rightElbow),
      ("leftHip", .leftHip), ("rightHip", .rightHip), ("leftKnee", .leftKnee), ("rightKnee", .rightKnee),
    ]
    // The tallest person in view, if Vision sees more than one.
    func height(_ p: [VNHumanBodyPoseObservation.JointName: VNRecognizedPoint]) -> CGFloat {
      let ys = p.values.filter { $0.confidence > 0.3 }.map(\.location.y)
      return (ys.max() ?? 0) - (ys.min() ?? 0)
    }
    var joints: [String: [Double]] = [:]
    let people = (body.results ?? []).compactMap { try? $0.recognizedPoints(.all) }
    if let points = people.max(by: { height($0) < height($1) }) {
      for (name, joint) in names {
        // Vision's points are 0–1 from the bottom-left; the mask's pixels are from the top-left.
        if let p = points[joint], p.confidence > 0.3 { joints[name] = [Double(p.location.x) * Double(mw), (1 - Double(p.location.y)) * Double(mh)] }
      }
    }
    return (mask, joints)
  }

  private func finish(_ result: DepthCaptureResult) {
    guard !done else { return }
    done = true
    voice.stopSpeaking(at: .immediate)
    onFinish?(result)
  }
}
