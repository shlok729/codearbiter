import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import javax.tools.FileObject;
import javax.tools.ForwardingJavaFileManager;
import javax.tools.JavaFileManager;
import javax.tools.JavaFileObject;
import javax.tools.SimpleJavaFileObject;
import javax.tools.ToolProvider;

/**
 * Compiles one source file to one JAR: the image has no shell to run javac and
 * jar in turn. It is trusted, and never runs submitted code: annotation
 * processing is off. Usage: Compile Main.java OUTPUT
 */
final class Compile {
    public static void main(String[] args) throws IOException {
        var compiler = ToolProvider.getSystemJavaCompiler();
        var messages = new PrintWriter(new OutputStreamWriter(System.err, StandardCharsets.UTF_8), true);
        Map<String, ByteArrayOutputStream> classes = new TreeMap<>();
        boolean compiled;
        try (var files = compiler.getStandardFileManager(null, null, StandardCharsets.UTF_8)) {
            var output = new ForwardingJavaFileManager<JavaFileManager>(files) {
                @Override
                public JavaFileObject getJavaFileForOutput(
                        Location location, String name, JavaFileObject.Kind kind, FileObject sibling) {
                    var entry = name.replace('.', '/') + kind.extension;
                    return new SimpleJavaFileObject(URI.create("memory:///" + name.hashCode()), kind) {
                        @Override
                        public OutputStream openOutputStream() {
                            var bytes = new ByteArrayOutputStream();
                            classes.put(entry, bytes);
                            return bytes;
                        }
                    };
                }
            };
            // Nothing but the one file and the JDK may be read.
            var options = List.of("-proc:none", "-implicit:none", "-Xmaxerrs", "20", "-Xmaxwarns", "0",
                    "-nowarn", "-g:source,lines", "-cp", "/nonexistent", "-sourcepath", "/nonexistent");
            compiled = compiler.getTask(messages, output, null, options, null,
                    files.getJavaFileObjects(Path.of(args[0]))).call();
        }
        if (compiled && !classes.containsKey("Main.class")) {
            messages.println("error: no class named Main outside a package");
            compiled = false;
        }
        if (!compiled) System.exit(1);

        try (var jar = new ZipOutputStream(Files.newOutputStream(Path.of(args[1])))) {
            // Stored, not compressed: unpacking would count as the program's CPU time.
            jar.setMethod(ZipOutputStream.STORED);
            for (var file : classes.entrySet()) {
                var bytes = file.getValue().toByteArray();
                var checksum = new CRC32();
                checksum.update(bytes);
                var entry = new ZipEntry(file.getKey());
                entry.setTime(0);
                entry.setSize(bytes.length);
                entry.setCrc(checksum.getValue());
                jar.putNextEntry(entry);
                jar.write(bytes);
            }
        }
    }
}
