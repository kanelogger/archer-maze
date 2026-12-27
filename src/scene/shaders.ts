// Register WebGL shaders in the same module graph as the engine. In Vite dev,
// dynamically loaded shaders can otherwise address a stale ShaderStore after re-bundling.
import '@babylonjs/core/Shaders/default.vertex'
import '@babylonjs/core/Shaders/default.fragment'
import '@babylonjs/core/Shaders/kernelBlur.vertex'
import '@babylonjs/core/Shaders/kernelBlur.fragment'
import '@babylonjs/core/Shaders/glowMapGeneration.vertex'
import '@babylonjs/core/Shaders/glowMapGeneration.fragment'
import '@babylonjs/core/Shaders/glowMapMerge.vertex'
import '@babylonjs/core/Shaders/glowMapMerge.fragment'
import '@babylonjs/core/Shaders/glowBlurPostProcess.fragment'
