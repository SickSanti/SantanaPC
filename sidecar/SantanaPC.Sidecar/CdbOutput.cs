using System.Text.RegularExpressions;

namespace SantanaPC.Sidecar;

/// <summary>Wyciąga najważniejsze pola z wyjścia cdb „!analyze -v” i ocenia, czy analiza się udała.</summary>
public static class CdbOutput
{
    private const int MaxFrames = 20;
    private const int MaxText = 60_000;

    public static DumpAnalysisDto Parse(string dump, string text, int exitCode)
    {
        string? F(string key)
        {
            // [ \t]* zamiast \s*: puste pole nie może przejąć wartości z następnej linii.
            var m = Regex.Match(text, @"^[ \t]*" + Regex.Escape(key) + @":[ \t]*(.+)$", RegexOptions.Multiline);
            var v = m.Success ? m.Groups[1].Value.Trim() : "";
            return v.Length > 0 ? v : null;
        }
        string? P(int i) => Hex(F($"BUGCHECK_P{i}")) ?? Hex(F($"Arg{i}"));

        var code = Hex(F("BUGCHECK_CODE"));
        var bucket = F("FAILURE_BUCKET_ID");
        var symbol = F("SYMBOL_NAME");
        var idx = text.IndexOf("Bugcheck Analysis", StringComparison.OrdinalIgnoreCase);
        if (exitCode != 0 || idx < 0 || (code == null && bucket == null && symbol == null))
            return DumpFiles.Fail(dump, Explain(text, exitCode));

        // Część z „!analyze -v”: bez wstępu cdb z listą modułów i bez komunikatów po „quit:”.
        var body = text[Math.Max(0, idx - 200)..];
        var quit = Regex.Match(body, @"^quit:", RegexOptions.Multiline);
        if (quit.Success) body = body[..quit.Index].TrimEnd();
        if (body.Length > MaxText) body = body[..MaxText] + "\n…(ucięte)";

        return new DumpAnalysisDto(
            dump, true, null,
            code != null ? "0x" + code[2..].PadLeft(8, '0') : null,
            F("BUGCHECK_STR"),
            F("MODULE_NAME"),
            F("IMAGE_NAME"),
            F("PROCESS_NAME"),
            bucket,
            symbol,
            body,
            F("System Uptime"),
            P(1), P(2), P(3), P(4),
            F("IMAGE_VERSION"),
            Stack(text),
            ErrorCode: Short(F("ERROR_CODE")),
            ExceptionCode: Short(F("EXCEPTION_CODE") ?? F("EXCEPTION_CODE_STR")));
    }

    /// <summary>„000000000000080e, Reason Code.” → „0x80E”.</summary>
    private static string? Hex(string? v)
    {
        if (v == null) return null;
        var m = Regex.Match(v, @"^(?:0x)?([0-9a-fA-F`]+)(?![0-9a-zA-Z_])");
        if (!m.Success) return null;
        var digits = m.Groups[1].Value.Replace("`", "").TrimStart('0').ToUpperInvariant();
        return "0x" + (digits.Length == 0 ? "0" : digits);
    }

    /// <summary>Opis NTSTATUS bywa bardzo długi: jedna linia, najwyżej 140 znaków, cięcie na granicy słowa.</summary>
    private static string? Short(string? v)
    {
        const int max = 140;
        if (v == null) return null;
        v = Regex.Replace(v, @"\s+", " ").Trim();
        if (v.Length <= max) return v;
        var cut = v.LastIndexOf(' ', max - 1);
        return v[..(cut > max / 2 ? cut : max - 1)].TrimEnd() + "…";
    }

    /// <summary>Same nazwy funkcji (bez adresów i argumentów), od najnowszej ramki.</summary>
    private static string? Stack(string text)
    {
        var m = Regex.Match(text, @"^STACK_TEXT:[^\r\n]*\r?\n((?:[ \t]*[^\s][^\r\n]*(?:\r?\n|$))+)", RegexOptions.Multiline);
        if (!m.Success) return null;
        var frames = m.Groups[1].Value
            .Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(l => l.LastIndexOf(" : ", StringComparison.Ordinal) is var i and >= 0 ? l[(i + 3)..].Trim() : l)
            .Where(l => l.Length > 0)
            .Take(MaxFrames)
            .Select((l, i) => $"{i:00} {l}")
            .ToList();
        return frames.Count > 0 ? string.Join("\n", frames) : null;
    }

    private static string Explain(string text, int exitCode)
    {
        var lines = text
            .Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(l => !l.StartsWith("NatVis script", StringComparison.OrdinalIgnoreCase) && l.Any(char.IsLetter))
            .ToList();
        var hits = lines.Where(l => Regex.IsMatch(l, @"\berror\b|could not|cannot|can't|unable to|failed|denied|corrupt", RegexOptions.IgnoreCase)).Take(3).ToList();
        if (hits.Count == 0) hits = lines.TakeLast(3).ToList();
        var detail = string.Join(" | ", hits);
        if (detail.Length > 400) detail = detail[..400] + "…";
        var head = exitCode != 0 ? $"WinDbg zakończył się błędem (kod 0x{exitCode:X})." : "WinDbg nie zwrócił wyniku analizy.";
        return detail.Length > 0 ? $"{head} {detail}" : $"{head} Brak komunikatu.";
    }
}
