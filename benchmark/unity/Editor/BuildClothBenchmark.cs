using System;
using System.IO;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;

/// <summary>Builds the benchmark's two players into the project's <c>Builds</c> folder: <c>-executeMethod BuildClothBenchmark.Run</c>.</summary>
public static class BuildClothBenchmark
{
    public static void Run()
    {
        const string scene = "Assets/ClothBenchmark.unity";
        EditorSceneManager.SaveScene(EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single), scene);
        var before = PlayerSettings.GetScriptingBackend(NamedBuildTarget.Standalone);
        try
        {
            foreach (var backend in new[] { ScriptingImplementation.IL2CPP, ScriptingImplementation.Mono2x })
            {
                PlayerSettings.SetScriptingBackend(NamedBuildTarget.Standalone, backend);
                var target = EditorUserBuildSettings.activeBuildTarget;
                var end = target == BuildTarget.StandaloneOSX ? ".app" : target == BuildTarget.StandaloneWindows64 ? ".exe" : "";
                var name = backend == ScriptingImplementation.IL2CPP ? "IL2CPP" : "Mono";
                var report = BuildPipeline.BuildPlayer(new[] { scene }, Path.Combine("Builds", name, "ClothBenchmark" + end), target, BuildOptions.None);
                if (report.summary.result != BuildResult.Succeeded) throw new Exception(name + " did not build.");
            }
        }
        finally
        {
            PlayerSettings.SetScriptingBackend(NamedBuildTarget.Standalone, before);
            AssetDatabase.DeleteAsset(scene);
        }
    }
}
