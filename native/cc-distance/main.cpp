#include <DistanceComputationTools.h>
#include <PointCloud.h>
#include <SimpleMesh.h>

#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <limits>
#include <stdexcept>

namespace {
constexpr char protocol[] = "HM2M0002";

template<typename T> T read(std::istream& in) {
    T value{};
    if (!in.read(reinterpret_cast<char*>(&value), sizeof(value)))
        throw std::runtime_error("Truncated worker input");
    return value;
}

template<typename T> void write(std::ostream& out, T value) {
    if (!out.write(reinterpret_cast<const char*>(&value), sizeof(value)))
        throw std::runtime_error("Could not write worker output");
}

CCVector3 point(std::istream& in) {
    const float x = read<float>(in), y = read<float>(in), z = read<float>(in);
    if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z))
        throw std::runtime_error("Non-finite point");
    return CCVector3(x, y, z);
}
}

int main(int argc, char** argv) {
    try {
        static_assert(sizeof(float) == 4 && sizeof(double) == 8 && sizeof(std::uint32_t) == 4);
        const std::uint32_t endian = 1;
        if (*reinterpret_cast<const unsigned char*>(&endian) != 1)
            throw std::runtime_error("Worker requires little-endian coordinates");
        if (argc == 2 && std::strcmp(argv[1], "--protocol") == 0) {
            std::cout << protocol << '\n';
            return 0;
        }
        if (argc != 3) throw std::runtime_error("Expected input and output file paths");
        std::ifstream in(argv[1], std::ios::binary);
        if (!in) throw std::runtime_error("Could not open worker input");
        std::array<char, 8> magic{};
        if (!in.read(magic.data(), magic.size()) || std::memcmp(magic.data(), protocol, 8))
            throw std::runtime_error("Invalid worker input signature");
        const auto vertexCount = read<std::uint32_t>(in);
        const auto triangleCount = read<std::uint32_t>(in);
        const auto pointCount = read<std::uint32_t>(in);
        const auto level = read<std::uint32_t>(in);
        const auto batchSize = read<std::uint32_t>(in);
        if (!vertexCount || !triangleCount || !pointCount || !batchSize || level < 1 || level > 10)
            throw std::runtime_error("Invalid geometry count or octree level");

        CCCoreLib::PointCloud vertices;
        CCCoreLib::SimpleMesh mesh(&vertices);
        if (!vertices.reserve(vertexCount) || !mesh.reserve(triangleCount))
            throw std::runtime_error("Could not reserve geometry");
        for (std::uint32_t i = 0; i < vertexCount; ++i) vertices.addPoint(point(in));
        for (std::uint32_t i = 0; i < triangleCount; ++i) {
            const auto a = read<std::uint32_t>(in), b = read<std::uint32_t>(in), c = read<std::uint32_t>(in);
            if (a >= vertexCount || b >= vertexCount || c >= vertexCount)
                throw std::runtime_error("Triangle index outside vertex array");
            mesh.addTriangle(a, b, c);
        }

        CCCoreLib::DistanceComputationTools::Cloud2MeshDistancesComputationParams params;
        params.octreeLevel = static_cast<unsigned char>(level);
        params.maxSearchDist = 0;
        params.useDistanceMap = false;
        params.signedDistances = false;
        params.robust = true;

        std::ofstream out(argv[2], std::ios::binary | std::ios::trunc);
        if (!out.write("HM2R0001", 8)) throw std::runtime_error("Could not open worker output");
        write(out, pointCount);
        std::uint32_t processed = 0;
        while (processed < pointCount) {
            const auto count = read<std::uint32_t>(in);
            if (!count || count > batchSize || count > pointCount - processed)
                throw std::runtime_error("Invalid point batch size");
            CCCoreLib::PointCloud cloud, closest;
            if (!cloud.reserve(count))
                throw std::runtime_error("Could not reserve point batch");
            for (std::uint32_t i = 0; i < count; ++i) cloud.addPoint(point(in));
            if (!cloud.enableScalarField()) throw std::runtime_error("Could not allocate distance field");
            params.CPSet = &closest;
            const int result = CCCoreLib::DistanceComputationTools::computeCloud2MeshDistances(&cloud, &mesh, params);
            if (result != 0 || closest.size() != count)
                throw std::runtime_error("CCCoreLib C2M failed: " + std::to_string(result));
            for (std::uint32_t i = 0; i < count; ++i) {
                const double distance = cloud.getPointScalarValue(i);
                const double triangle = closest.getPointScalarValue(i);
                const CCVector3* p = closest.getPoint(i);
                if (!std::isfinite(distance) || distance < 0 || !std::isfinite(triangle) ||
                    triangle < 0 || triangle >= triangleCount || std::floor(triangle) != triangle ||
                    !std::isfinite(p->x) || !std::isfinite(p->y) || !std::isfinite(p->z))
                    throw std::runtime_error("Invalid CCCoreLib result");
                write(out, distance);
                write(out, p->x); write(out, p->y); write(out, p->z);
                write(out, static_cast<std::uint32_t>(triangle));
            }
            processed += count;
        }
        if (in.peek() != std::char_traits<char>::eof()) throw std::runtime_error("Unexpected trailing worker input");
        out.flush();
        if (!out) throw std::runtime_error("Could not finish worker output");
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
