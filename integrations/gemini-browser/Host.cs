// Built per-user with Windows PowerShell 5.1. Never write logs to native stdout.
using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Security.Cryptography;
using System.Security.Principal;

public static class HuajingHost {
    static byte[] ReadExact(Stream s, int count) {
        var data = new byte[count];
        int n = 0;
        while (n < count) {
            int part = s.Read(data, n, count - n);
            if (part == 0) throw new EndOfStreamException();
            n += part;
        }
        return data;
    }
    static byte[] Join(params byte[][] parts) {
        using (var stream = new MemoryStream()) {
            foreach (byte[] part in parts) stream.Write(part, 0, part.Length);
            return stream.ToArray();
        }
    }
    static byte[] Mac(byte[] key, string side, params byte[][] payload) {
        using (var h = new HMACSHA256(key)) {
            return h.ComputeHash(Join(Encoding.ASCII.GetBytes(side), Join(payload)));
        }
    }
    static void Forward(Stream src, Stream dest) {
        byte[] length = ReadExact(src, 4);
        int size = BitConverter.ToInt32(length, 0);
        if (size <= 0 || size > 900 * 1024) throw new InvalidDataException();
        var body = ReadExact(src, size);
        dest.Write(length, 0, 4);
        dest.Write(body, 0, size);
        dest.Flush();
    }
    public static int Main(string[] args) {
        try {
            var root = AppDomain.CurrentDomain.BaseDirectory;
            if (args.Length < 1 || Array.IndexOf(File.ReadAllLines(Path.Combine(root, "origins.txt")), args[0]) < 0) return 2;
            byte[] key = File.ReadAllBytes(Path.Combine(root, "pair.key"));
            if (key.Length != 32) return 3;
            string name = "huajing-gemini-" + BitConverter.ToString(Mac(key, "pipe")).Replace("-", "").ToLowerInvariant();
            using (var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.None, TokenImpersonationLevel.Identification)) {
                pipe.Connect(4000);
                byte[] client = new byte[32];
                using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(client);
                pipe.Write(client, 0, 32);
                byte[] nonce = ReadExact(pipe, 32);
                byte[] actual = ReadExact(pipe, 32);
                byte[] expected = Mac(key, "server", client, nonce);
                int diff = 0;
                for (int i = 0; i < 32; i++) diff |= actual[i] ^ expected[i];
                if (diff != 0) return 4;
                pipe.Write(Mac(key, "client", client, nonce), 0, 32);
                var input = Console.OpenStandardInput();
                var output = Console.OpenStandardOutput();
                while (true) {
                    Forward(input, pipe);
                    Forward(pipe, output);
                }
            }
        } catch (EndOfStreamException) { return 0; }
          catch { return 1; }
    }
}
