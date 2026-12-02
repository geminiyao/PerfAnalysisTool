using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEditorInternal;
using UnityEngine;

namespace AOE.Editor.Performance
{
    public static class ExportProfilerTimeline
    {
        [Serializable] private class Job { public string input; public string output; public int[] frames; }
        [Serializable] private class Manifest { public Job[] jobs; }

        public static void Run()
        {
            try
            {
                var manifest = JsonUtility.FromJson<Manifest>(File.ReadAllText(Environment.GetEnvironmentVariable("ZOOM_TIMELINE_MANIFEST")));
                RawToPdataBatchmode.ConfigureFrameHistory();
                foreach (var job in manifest.jobs)
                {
                    ProfilerDriver.LoadProfile(job.input, false);
                    Directory.CreateDirectory(job.output);
                    using (var iter = new ProfilerFrameDataIterator())
                    {
                        foreach (int displayFrame in job.frames)
                        {
                            int index = displayFrame - 1;
                            if (index < ProfilerDriver.firstFrameIndex || index > ProfilerDriver.lastFrameIndex)
                                throw new InvalidDataException("Frame outside loaded profile: " + displayFrame);
                            WriteFrame(iter, index, Path.Combine(job.output, displayFrame + ".bin"));
                        }
                    }
                    Debug.Log("Timeline exported: " + job.input + " (" + job.frames.Length + " frames)");
                }
            }
            catch (Exception e) { Debug.LogException(e); EditorApplication.Exit(1); }
        }

        private static void WriteFrame(ProfilerFrameDataIterator iter, int index, string path)
        {
            using (var writer = new BinaryWriter(File.Create(path)))
            {
                iter.SetRoot(index, 0);
                writer.Write(iter.frameTimeMS);
                int threads = iter.GetThreadCount(index);
                writer.Write(threads);
                var names = new Dictionary<string, int>();
                var orderedNames = new List<string>();
                for (int t = 0; t < threads; t++)
                {
                    iter.SetRoot(index, t);
                    writer.Write(iter.GetThreadName() ?? "");
                    writer.Write(iter.GetGroupName() ?? "");
                    long countPosition = writer.BaseStream.Position;
                    writer.Write(0);
                    int count = 0;
                    while (iter.Next(true))
                    {
                        string name = iter.name ?? "";
                        int id;
                        if (!names.TryGetValue(name, out id))
                        {
                            id = orderedNames.Count;
                            names.Add(name, id);
                            orderedNames.Add(name);
                        }
                        writer.Write(id);
                        writer.Write(iter.depth);
                        writer.Write(iter.startTimeMS);
                        writer.Write(iter.durationMS);
                        writer.Write(iter.group);
                        count++;
                    }
                    long end = writer.BaseStream.Position;
                    writer.BaseStream.Position = countPosition;
                    writer.Write(count);
                    writer.BaseStream.Position = end;
                }
                writer.Write(orderedNames.Count);
                foreach (string name in orderedNames) writer.Write(name);
            }
        }
    }
}
