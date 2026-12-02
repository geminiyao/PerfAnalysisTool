using System;
using System.IO;
using UnityEditor;
using UnityEditorInternal;
using UnityEngine;
using UnityEngine.Profiling;

namespace AOE.Editor.Performance
{
    public static class ExportCpuUsage
    {
        [Serializable] private class Job { public string input; public string output; public int[] frames; }
        [Serializable] private class Manifest { public Job[] jobs; }
        [Serializable] private class Column { public string name; public float[] values; }
        [Serializable] private class Chart { public int first; public Column[] columns; }

        public static void Run()
        {
            try
            {
                var manifest = JsonUtility.FromJson<Manifest>(File.ReadAllText(Environment.GetEnvironmentVariable("ZOOM_TIMELINE_MANIFEST")));
                RawToPdataBatchmode.ConfigureFrameHistory();
                foreach (var job in manifest.jobs)
                {
                    ProfilerDriver.LoadProfile(job.input, false);
                    var names = ProfilerDriver.GetGraphStatisticsPropertiesForArea(ProfilerArea.CPU);
                    int first = job.frames[0], last = job.frames[job.frames.Length - 1];
                    if (first - 1 < ProfilerDriver.firstFrameIndex || last - 1 > ProfilerDriver.lastFrameIndex || names.Length == 0)
                        throw new InvalidDataException("Invalid CPU chart range or categories: " + job.input);
                    var chart = new Chart { first = first, columns = new Column[names.Length] };
                    for (int i = 0; i < names.Length; i++)
                    {
                        int id = ProfilerDriver.GetStatisticsIdentifierForArea(ProfilerArea.CPU, names[i]);
                        if (id < 0) throw new InvalidDataException(names[i]);
                        var values = new float[last - first + 1];
                        float maximum;
                        ProfilerDriver.GetStatisticsValues(id, first - 1, 1f, values, out maximum);
                        chart.columns[i] = new Column { name = names[i], values = values };
                    }
                    Directory.CreateDirectory(job.output);
                    File.WriteAllText(Path.Combine(job.output, "cpu-usage.json"), JsonUtility.ToJson(chart));
                    Debug.Log("CPU chart exported: " + job.input + " / " + string.Join(", ", names));
                }
            }
            catch (Exception ex) { Debug.LogException(ex); EditorApplication.Exit(1); }
        }
    }
}
